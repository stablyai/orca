import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { addIssueComment, createIssue, getIssue, listIssues } from '../issues/gitlab-issue-queries'
import { updateIssue } from '../issues/issue-update'
import { listMergeRequests } from '../merge-requests/merge-request-list'
import { addMRComment } from '../merge-requests/merge-request-review-mutations'
import { updateMR } from '../merge-requests/merge-request-update'
import { fetchMRFiles } from '../merge-requests/mr-file-diffs'
import {
  fetchMRApprovalState,
  fetchMRReviewers
} from '../merge-requests/mr-reviewers-and-approvals'
import { getWorkItemDetails } from '../work-items/work-item-details'
import { loadPullRequestLinkedIssue } from '../../source-control/pull-request-linked-issue'
import { _resetKnownHostsCache } from './gitlab-known-host-probe'
import { _resetProjectRefCache } from './gitlab-project-ref-resolution'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const apiHost = 'gitlab.example.test'
const otherApiHost = 'other.example.test'
const sshHost = 'ssh.gitlab.example.test'
const remote = (path: string): string => `git@${sshHost}:${path}.git`

type GlabFixture = {
  /** ssh_host per logged-in API host; '' leaves it unset. */
  sshHosts: Record<string, string>
  /** Projects each API host serves, by path. */
  projects: Record<string, string[]>
  unreachableHosts?: string[]
  /** API hosts whose ssh_host read fails, unlike an unset one. */
  unreadConfigHosts?: string[]
}

let repoPath: string
let calls: string[]

beforeEach(async () => {
  _resetKnownHostsCache()
  _resetProjectRefCache()
  calls = []
  repoPath = await mkdtemp(join(tmpdir(), 'gitlab-split-host-'))
  execFileSync('git', ['init', '--quiet', repoPath])
})

afterEach(async () => {
  await rm(repoPath, { recursive: true, force: true })
})

function addRemote(name: string, url: string): void {
  execFileSync('git', ['-C', repoPath, 'remote', 'add', name, url])
}

function mockGlab(fixture: GlabFixture): void {
  vi.mocked(glabExecFileAsync).mockImplementation(async (args, options) => {
    const reply = (stdout: string) => ({ stdout, stderr: '' })
    const hosts = Object.keys(fixture.sshHosts)
    // glab's HostnameValidator rejects a port in --hostname; GITLAB_HOST accepts one.
    if (args.includes('--hostname') && /:\d+$/.test(args[args.indexOf('--hostname') + 1])) {
      throw new Error('Error parsing --hostname: invalid hostname')
    }
    if (args[0] === 'auth') {
      if (args[3] && !hosts.includes(args[3])) {
        throw new Error(`${args[3]} has not been authenticated with glab`)
      }
      return reply(hosts.map((host) => `Logged in to ${host} as demo-user`).join('\n'))
    }
    if (args[0] === 'config') {
      if (fixture.unreadConfigHosts?.includes(args[4])) {
        throw new Error('glab config: read timed out')
      }
      return reply(fixture.sshHosts[args[4]] ?? '')
    }
    if (args[0] === 'api' && args[1] === '--hostname') {
      const [, , host, endpoint] = args
      calls.push(`probe ${host}`)
      if (fixture.unreachableHosts?.includes(host)) {
        throw new Error(`dial tcp ${host}: i/o timeout`)
      }
      const path = decodeURIComponent(endpoint.replace(/^projects\//, ''))
      if (!fixture.projects[host]?.includes(path)) {
        throw new Error('glab: 404 Project Not Found (HTTP 404)')
      }
      return reply(JSON.stringify({ path_with_namespace: path, ssh_url_to_repo: remote(path) }))
    }
    const target = options?.env?.GITLAB_HOST ?? 'cwd'
    const endpoint = args.find((arg) => arg.startsWith('projects/')) ?? args.at(-1) ?? ''
    const method = args.includes('-X') ? `${args[args.indexOf('-X') + 1]} ` : ''
    calls.push(
      `${args[0]} ${method}${args[0] === 'api' ? endpoint.split('?')[0] : args[1]} @${target}`
    )
    if (method === 'POST ' && endpoint.endsWith('/issues')) {
      return reply(JSON.stringify({ iid: 44, web_url: 'https://gitlab.example.test/issues/44' }))
    }
    if (/\/issues(\?|\/42$)/.test(endpoint)) {
      const issue = { iid: 42, title: 'Sample issue', state: 'opened' }
      return reply(JSON.stringify(endpoint.endsWith('/42') ? issue : [issue]))
    }
    if (endpoint.includes('/merge_requests?')) {
      return reply(JSON.stringify([{ iid: 43, title: 'Sample merge request', state: 'opened' }]))
    }
    return reply('[]')
  })
}

it.each([
  ['glab ssh_host config', { [apiHost]: sshHost, [otherApiHost]: '' }],
  ['GITLAB_SSH_HOST applied to every host', { [apiHost]: sshHost, [otherApiHost]: sshHost }]
])('lists and opens tasks from the verified API host (%s)', async (_, sshHosts) => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({ sshHosts, projects: { [apiHost]: ['demo/sample'] } })

  const [issues, mergeRequests] = await Promise.all([
    listIssues(repoPath),
    listMergeRequests(repoPath)
  ])
  const details = await getWorkItemDetails(repoPath, 42, 'issue')

  expect(issues.items.map(({ number }) => number)).toEqual([42])
  expect(mergeRequests.items).toMatchObject([
    { number: 43, projectRef: { host: apiHost, path: 'demo/sample' } }
  ])
  expect(details?.item).toMatchObject({ number: 42 })
  expect(calls).toContain(`api projects/demo%2Fsample/issues @${apiHost}`)
  expect(calls).toContain(`api projects/demo%2Fsample/merge_requests @${apiHost}`)
  expect(calls).toContain(`api projects/demo%2Fsample/issues/42 @${apiHost}`)
  expect(calls).toContain(`api projects/demo%2Fsample/issues/42/discussions @${apiHost}`)
})

it('writes issues to the verified API host when every host shares the SSH host', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'] }
  })

  const results = [
    await createIssue(repoPath, 'Sample issue', 'Body'),
    await addIssueComment(repoPath, 42, 'Comment'),
    await updateIssue(repoPath, 42, { body: 'Edited' })
  ]

  expect(results.map(({ ok }) => ok)).toEqual([true, true, true])
  expect(calls.filter((call) => !call.startsWith('probe'))).toEqual([
    `api POST projects/demo%2Fsample/issues @${apiHost}`,
    `api POST projects/demo%2Fsample/issues/42/notes @${apiHost}`,
    `api PUT projects/demo%2Fsample/issues/42 @${apiHost}`
  ])
})

it('sends merge request review reads and writes to the verified API host', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'] }
  })
  const projectRef = { host: apiHost, path: 'demo/sample' }

  const results = [
    await addMRComment(repoPath, 43, 'Comment'),
    await updateMR(repoPath, 43, { body: 'Edited' })
  ]
  await fetchMRReviewers(repoPath, projectRef, 43)
  await fetchMRApprovalState(repoPath, projectRef, 43)
  await fetchMRFiles(repoPath, projectRef, 43)

  expect(results.map(({ ok }) => ok)).toEqual([true, true])
  expect(calls.filter((call) => !call.startsWith('probe'))).toEqual([
    `api POST projects/demo%2Fsample/merge_requests/43/notes @${apiHost}`,
    `api PUT projects/demo%2Fsample/merge_requests/43 @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/reviewers @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/approvals @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/approval_state @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/diffs @${apiHost}`
  ])
})

it('reads tasks from a same-host instance on a custom port', async () => {
  const portHost = `${apiHost}:8080`
  addRemote('origin', `http://${portHost}/demo/sample.git`)
  mockGlab({ sshHosts: { [portHost]: '' }, projects: {} })

  const issues = await listIssues(repoPath)
  const details = await getWorkItemDetails(repoPath, 42, 'issue')

  expect(issues.error).toBeUndefined()
  expect(issues.items.map(({ number }) => number)).toEqual([42])
  expect(details?.item).toMatchObject({ number: 42 })
  expect(calls).toContain(`api projects/demo%2Fsample/issues @${portHost}`)
})

it('keeps the single verified host while another mapped host is unreachable, without caching it', async () => {
  addRemote('origin', remote('demo/sample'))
  const fixture: GlabFixture = {
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'] },
    unreachableHosts: [otherApiHost]
  }
  mockGlab(fixture)

  expect((await listIssues(repoPath)).items.map(({ number }) => number)).toEqual([42])

  fixture.unreachableHosts = []
  fixture.projects[otherApiHost] = ['demo/sample']
  expect((await listIssues(repoPath)).error?.type).toBe('not_found')
})

it('keeps the single verified host while another ssh_host read fails, without caching it', async () => {
  addRemote('origin', remote('demo/sample'))
  const fixture: GlabFixture = {
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'], [otherApiHost]: ['demo/sample'] },
    unreadConfigHosts: [otherApiHost]
  }
  mockGlab(fixture)

  expect((await listIssues(repoPath)).items.map(({ number }) => number)).toEqual([42])

  fixture.unreadConfigHosts = []
  expect((await listIssues(repoPath)).error?.type).toBe('not_found')
})

it('treats a mapping that two hosts verify as no match, keeping the cwd merge request fallback', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'], [otherApiHost]: ['demo/sample'] }
  })

  const [issues, mergeRequests] = await Promise.all([
    listIssues(repoPath),
    listMergeRequests(repoPath)
  ])

  expect(issues.error?.type).toBe('not_found')
  expect(mergeRequests.error).toBeUndefined()
  expect(calls.filter((call) => !call.startsWith('probe'))).toEqual(['mr list @cwd'])
})

it('falls back to origin when the upstream SSH project is not verified', async () => {
  addRemote('upstream', remote('missing/sample'))
  addRemote('origin', remote('demo/sample'))
  mockGlab({ sshHosts: { [apiHost]: sshHost }, projects: { [apiHost]: ['demo/sample'] } })

  const issues = await listIssues(repoPath)

  expect(issues.items.map(({ number }) => number)).toEqual([42])
})

it('reports an unreachable mapped API host as a retryable read error', async () => {
  addRemote('origin', remote('demo/sample'))
  const fixture: GlabFixture = {
    sshHosts: { [apiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'] },
    unreachableHosts: [apiHost]
  }
  mockGlab(fixture)

  const [issues, mergeRequests] = await Promise.all([
    listIssues(repoPath),
    listMergeRequests(repoPath)
  ])
  expect(issues.error?.type).toBe('network_error')
  expect(mergeRequests.error?.type).toBe('network_error')

  fixture.unreachableHosts = []
  expect((await listIssues(repoPath)).items.map(({ number }) => number)).toEqual([42])
})

it('reads a linked issue as unavailable while its mapped API host is unreachable', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample'] },
    unreachableHosts: [apiHost]
  })

  await expect(getIssue(repoPath, 42)).resolves.toBeNull()
  await expect(
    loadPullRequestLinkedIssue({
      meta: { linkedGitLabIssue: 42 },
      provider: 'gitlab',
      repoPath
    })
  ).resolves.toEqual({
    provider: 'gitlab',
    number: 42,
    title: '(title unavailable)',
    description: ''
  })
})
