import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { parseSshGOutput, resolveWithSshG } from '../../ssh/config/ssh-g-config-resolution'
import { addIssueComment, createIssue, listIssues } from '../issues/gitlab-issue-queries'
import { getIssueProjectRef } from '../issues/gitlab-issue-source-resolution'
import { updateIssue } from '../issues/issue-update'
import { resolveReviewSourceProject } from '../merge-requests/branch-review-source'
import { listMergeRequests } from '../merge-requests/merge-request-list'
import { closeMR } from '../merge-requests/merge-request-state-mutations'
import { addMRComment } from '../merge-requests/merge-request-review-mutations'
import { updateMR } from '../merge-requests/merge-request-update'
import { fetchMRFiles } from '../merge-requests/mr-file-diffs'
import {
  fetchMRApprovalState,
  fetchMRReviewers
} from '../merge-requests/mr-reviewers-and-approvals'
import { retryJob } from '../pipelines/pipeline-job-mutations'
import { getWorkItemDetails } from '../work-items/work-item-details'
import { _resetKnownHostsCache, allHostsProbes, getGlabKnownHosts } from './gitlab-known-host-probe'
import { getProjectRef, getProjectRefForRemote } from './gitlab-project-ref-resolution'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

vi.mock(import('../../ssh/config/ssh-g-config-resolution'), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveWithSshG: vi.fn()
}))

const apiHost = 'gitlab.example.test'
const otherApiHost = 'other.example.test'
const sshHost = 'ssh.gitlab.example.test'
const remote = (path: string): string => `git@${sshHost}:${path}.git`

type GlabFixture = {
  /** ssh_host per logged-in API host; '' leaves it unset. */
  sshHosts: Record<string, string>
  /** Configured hosts whose login expired, which makes a plain `auth status` exit 1. */
  expiredHosts?: string[]
  /** glab's default host when it is not gitlab.com; a plain `auth status` then prints only this one. */
  defaultHost?: string
  envToken?: string
  /** Projects each API host serves, by path. */
  projects: Record<string, string[]>
  /** Host glab picks by itself for a call that names none. */
  inferredHost?: string
  unreachableHosts?: string[]
  /** SSH port projects name on their own API host, instead of on `sshHost`. */
  sshPort?: number
  /** Served projects whose reads fail with a 502. */
  failingProjects?: string[]
}

let repoPath: string
let calls: string[]

beforeEach(async () => {
  _resetKnownHostsCache()
  vi.mocked(glabExecFileAsync).mockClear()
  mockSshConfig({})
  calls = []
  repoPath = await mkdtemp(join(tmpdir(), 'gitlab-split-host-'))
  execFileSync('git', ['init', '--quiet', repoPath])
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(repoPath, { recursive: true, force: true })
})

function addRemote(name: string, url: string): void {
  execFileSync('git', ['-C', repoPath, 'remote', 'add', name, url])
}

/** `HostName[:Port]` per `Host` alias, which OpenSSH matches by case; null makes `ssh -G` fail. */
function mockSshConfig(hostnames: Record<string, string | null>): void {
  vi.mocked(resolveWithSshG).mockImplementation(async (host) => {
    const hostname = host in hostnames ? hostnames[host] : host
    if (hostname === null) {
      return null
    }
    const [name, port = '22'] = hostname.split(':')
    return parseSshGOutput(`hostname ${name}\nport ${port}`)
  })
}

function allHostsProbeCount(): number {
  return vi
    .mocked(glabExecFileAsync)
    .mock.calls.filter(([args]) => args.join(' ') === 'auth status --all').length
}

function mockGlab(fixture: GlabFixture): void {
  vi.mocked(glabExecFileAsync).mockImplementation(async (args, options) => {
    const reply = (stdout: string) => ({ stdout, stderr: '' })
    const hosts = Object.keys(fixture.sshHosts)
    // glab's HostnameValidator rejects a port in --hostname; GITLAB_HOST accepts one.
    if (args.includes('--hostname') && /:\d+$/.test(args[args.indexOf('--hostname') + 1])) {
      throw new Error('Error parsing --hostname: invalid hostname')
    }
    if (args[0] === 'config') {
      return reply(args[2] === 'token' ? (fixture.envToken ?? '') : '')
    }
    if (args[0] === 'auth') {
      if (args[3] && !hosts.includes(args[3])) {
        throw new Error(`${args[3]} has not been authenticated with glab`)
      }
      const shownHost = args[3] ?? (args.includes('--all') ? undefined : fixture.defaultHost)
      const shown = shownHost ? [shownHost] : hosts
      const isExpired = (host: string) => fixture.expiredHosts?.includes(host) ?? false
      const output = shown
        .flatMap((host) => [
          host,
          isExpired(host)
            ? `  x ${host}: API call failed: 401 Unauthorized`
            : `  \u2713 Logged in to ${host} as demo-user (config)`,
          ...(fixture.sshHosts[host] ? [`  \u2713 SSH Host: ${fixture.sshHosts[host]}`] : [])
        ])
        .join('\n')
      if (shown.some(isExpired)) {
        throw Object.assign(new Error('Command failed: glab auth status'), {
          code: 1,
          killed: false,
          signal: null,
          outputTruncated: false,
          stdout: '',
          stderr: output
        })
      }
      return reply(output)
    }
    // glab ignores gitlab.com as an override and infers the host from the checkout's remote.
    const pinnedHost = options?.env?.GITLAB_HOST
    const namedHost = args.includes('--hostname')
      ? args[args.indexOf('--hostname') + 1]
      : args.find((arg) => arg.startsWith('https://'))?.split('/')[2]
    const target =
      namedHost ??
      (!pinnedHost || pinnedHost === 'gitlab.com' ? (fixture.inferredHost ?? 'cwd') : pinnedHost)
    if (args[0] === 'mr') {
      calls.push(`mr ${args[1]} @${target}`)
      return reply('')
    }
    const endpoint = args.find((arg) => arg.startsWith('projects/')) ?? args.at(-1) ?? ''
    const method = args.includes('-X') ? `${args[args.indexOf('-X') + 1]} ` : ''
    const projectPath = endpoint.match(/^projects\/([^/?:]+)$/)?.[1]
    calls.push(
      projectPath ? `project @${target}` : `api ${method}${endpoint.split('?')[0]} @${target}`
    )
    if (target !== 'cwd' && !hosts.includes(target)) {
      throw new Error('glab: 401 Unauthorized (HTTP 401)')
    }
    if (fixture.unreachableHosts?.includes(target)) {
      throw new Error(`dial tcp ${target}: i/o timeout`)
    }
    if (projectPath) {
      const path = decodeURIComponent(projectPath)
      const servingHost = target === 'cwd' ? apiHost : target
      if (!fixture.projects[servingHost]?.includes(path)) {
        throw new Error('glab: 404 Project Not Found (HTTP 404)')
      }
      if (fixture.failingProjects?.includes(path)) {
        throw new Error('glab: 502 Bad Gateway (HTTP 502)')
      }
      const sshUrl = fixture.sshPort
        ? `ssh://git@${servingHost}:${fixture.sshPort}/${path}.git`
        : remote(path)
      return reply(JSON.stringify({ id: 5, path_with_namespace: path, ssh_url_to_repo: sshUrl }))
    }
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
  [
    'GITLAB_SSH_HOST applied to every host',
    { 'gitlab.com': sshHost, [apiHost]: sshHost, [otherApiHost]: sshHost }
  ]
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

it('lists issues and merge requests when glab defaults to another configured host', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: '' },
    defaultHost: otherApiHost,
    projects: { [apiHost]: ['demo/sample'] }
  })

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
  expect(allHostsProbeCount()).toBe(1)
})

it('never offers an environment token to the hosts that glab omits', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: '' },
    defaultHost: otherApiHost,
    envToken: 'default-host-token',
    projects: { [apiHost]: ['demo/sample'] }
  })

  expect((await listIssues(repoPath)).items).toEqual([])
  expect(allHostsProbeCount()).toBe(0)
  expect(calls).toEqual([])
})

it('keeps a matched project when an omitted login with the same SSH host is broken', async () => {
  addRemote('origin', remote('demo/sample'))
  addRemote('unmatched', 'git@forge.example.test:team/app.git')
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    defaultHost: apiHost,
    expiredHosts: [otherApiHost],
    unreachableHosts: [otherApiHost],
    projects: { [apiHost]: ['demo/sample'] }
  })
  const knownHosts = await getGlabKnownHosts()

  expect(await getProjectRefForRemote(repoPath, 'unmatched', knownHosts)).toBeNull()
  expect(allHostsProbeCount()).toBe(1)
  expect(await getProjectRef(repoPath, knownHosts)).toEqual({ host: apiHost, path: 'demo/sample' })
})

it('does not ask every glab login about an alias of another public forge', async () => {
  addRemote('origin', 'git@github-work:acme/app.git')
  mockSshConfig({ 'github-work': 'github.com' })
  mockGlab({ sshHosts: { [apiHost]: sshHost }, projects: {} })

  expect(await getProjectRef(repoPath, await getGlabKnownHosts())).toBeNull()
  expect(allHostsProbeCount()).toBe(0)
})

it('does not wait again for every glab login after that check timed out', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  addRemote('origin', remote('demo/sample'))
  mockGlab({
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: '' },
    defaultHost: otherApiHost,
    projects: { [apiHost]: ['demo/sample'] }
  })
  const answer = vi.mocked(glabExecFileAsync).getMockImplementation()!
  const retry = Promise.withResolvers<void>()
  vi.mocked(glabExecFileAsync).mockImplementation(async (args, options) => {
    if (args.includes('--all')) {
      if (allHostsProbeCount() === 1) {
        throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' })
      }
      await retry.promise
    }
    return answer(args, options)
  })
  const knownHosts = await getGlabKnownHosts()
  expect(await getProjectRef(repoPath, knownHosts)).toBeNull()

  vi.setSystemTime(Date.now() + 5 * 60_001)
  expect(await getProjectRef(repoPath, knownHosts)).toBeNull()

  retry.resolve()
  await allHostsProbes.get('native')?.promise
  vi.setSystemTime(Date.now() + 5 * 60_001)
  expect(await getProjectRef(repoPath, knownHosts)).toEqual({ host: apiHost, path: 'demo/sample' })
  expect(allHostsProbeCount()).toBe(2)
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
  expect(calls.filter((call) => !call.startsWith('project '))).toEqual([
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
    await updateMR(repoPath, 43, { body: 'Edited' }),
    await retryJob(repoPath, 7)
  ]
  await fetchMRReviewers(repoPath, projectRef, 43)
  await fetchMRApprovalState(repoPath, projectRef, 43)
  await fetchMRFiles(repoPath, projectRef, 43)
  const source = await resolveReviewSourceProject({
    repoPath,
    target: projectRef,
    urls: [remote('demo/sample')],
    localGitOptions: {}
  })

  expect(results.map(({ ok }) => ok)).toEqual([true, true, true])
  expect(source).toEqual({ project: projectRef, id: 5 })
  expect(calls.filter((call) => !call.startsWith('project '))).toEqual([
    `api POST projects/demo%2Fsample/merge_requests/43/notes @${apiHost}`,
    `api PUT projects/demo%2Fsample/merge_requests/43 @${apiHost}`,
    `api POST projects/demo%2Fsample/jobs/7/retry @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/reviewers @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/approvals @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/approval_state @${apiHost}`,
    `api projects/demo%2Fsample/merge_requests/43/diffs @${apiHost}`
  ])
})

it.each(['standard', 'clamped', 'small', 'legacy'])(
  'reads merge request files past the first page up to 300 on %s hosts',
  async (host) => {
    const changes = Array.from({ length: 301 }, (_, index) => ({ new_path: `file-${index + 1}` }))
    vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
      const url = new URL(args.at(-1) ?? '', 'https://gitlab.example')
      if (url.pathname.endsWith('/changes')) {
        return { stdout: JSON.stringify({ changes, overflow: true }), stderr: '' }
      }
      if (host === 'legacy') {
        throw new Error('HTTP 404')
      }
      const requestedSize = Number(url.searchParams.get('per_page'))
      if (host === 'small' && requestedSize > 20) {
        throw new Error('HTTP 400 invalid per_page')
      }
      const size = host === 'clamped' ? 20 : requestedSize
      const page = Number(url.searchParams.get('page'))
      const body = JSON.stringify(changes.slice((page - 1) * size, page * size))
      const headers = `HTTP/2 200 OK\r\nX-Next-Page: ${page + 1}\r\n\r\n`
      return { stdout: headers + body, stderr: '' }
    })

    const { files, filesIncomplete } = await fetchMRFiles(repoPath, { host, path: 'team/app' }, 43)
    expect(filesIncomplete).toBe(true)
    expect(files).toHaveLength(300)
    expect(files.at(-1)?.path).toBe('file-300')
  }
)

it('keeps the merge request files already read when a later page fails', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ new_path: `file-${index + 1}` }))
  vi.mocked(glabExecFileAsync)
    .mockResolvedValueOnce({ stdout: JSON.stringify(firstPage), stderr: '' })
    .mockRejectedValue(new Error('HTTP 500'))

  const { files, filesIncomplete } = await fetchMRFiles(
    repoPath,
    { host: 'paged.example', path: 'team/app' },
    43
  )
  expect(filesIncomplete).toBe(true)
  expect(files).toHaveLength(100)
})

it('keeps a large merge request inside the 8 MiB reply phones accept', async () => {
  const diff = `@@ -1 +1 @@\n+${'x'.repeat(30_000)}`
  const changes = Array.from({ length: 300 }, (_, index) => ({ new_path: `file-${index}`, diff }))
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    const page = Number(
      new URL(args.at(-1) ?? '', 'https://gitlab.example').searchParams.get('page')
    )
    return { stdout: JSON.stringify(changes.slice((page - 1) * 100, page * 100)), stderr: '' }
  })

  const { files, filesIncomplete } = await fetchMRFiles(
    repoPath,
    { host: 'large.example', path: 'team/app' },
    43
  )
  expect(files).toHaveLength(300)
  expect(filesIncomplete).toBeUndefined()
  expect(files.slice(0, 100).every((file) => file.diff === diff)).toBe(true)
  expect(files.at(-1)?.additions).toBe(1)
  expect(Buffer.byteLength(JSON.stringify(files))).toBeLessThan(8 * 1024 * 1024)
})

it('leaves a host without an ssh_host to cwd inference, which knows its port', async () => {
  addRemote('origin', `http://${apiHost}:8080/demo/sample.git`)
  mockGlab({ sshHosts: { [apiHost]: '' }, projects: {} })

  const issues = await listIssues(repoPath)
  const details = await getWorkItemDetails(repoPath, 42, 'issue')

  expect(issues.error).toBeUndefined()
  expect(issues.items.map(({ number }) => number)).toEqual([42])
  expect(details?.item).toMatchObject({ number: 42 })
  expect(calls).toContain('api projects/demo%2Fsample/issues @cwd')
})

it('confirms a mapped API host with a port once', async () => {
  const portHost = `${apiHost}:8443`
  addRemote('origin', remote('demo/sample'))
  mockGlab({ sshHosts: { [portHost]: sshHost }, projects: { [portHost]: ['demo/sample'] } })

  const reads = [await listIssues(repoPath), await listIssues(repoPath)]

  expect(reads.map(({ items }) => items.map(({ number }) => number))).toEqual([[42], [42]])
  expect(calls).toEqual([
    `project @${portHost}`,
    `api projects/demo%2Fsample/issues @${portHost}`,
    `api projects/demo%2Fsample/issues @${portHost}`
  ])
})

it('confirms a WSL project once, although its repo has no git config signature', async () => {
  addRemote('origin', remote('demo/sample'))
  mockGlab({ sshHosts: { [apiHost]: sshHost }, projects: { [apiHost]: ['demo/sample'] } })
  const knownHosts = await getGlabKnownHosts(null, { wslDistro: 'Ubuntu' })
  const resolve = () => getProjectRef(repoPath, knownHosts, null, { wslDistro: 'Ubuntu' })

  const refs = [await resolve(), await resolve(), await resolve()]

  const projectRef = { host: apiHost, path: 'demo/sample' }
  expect(refs).toEqual([projectRef, projectRef, projectRef])
  expect(calls).toEqual([`project @${apiHost}`])
})

it.each([
  ['every host', undefined],
  ['only the default host', otherApiHost]
])(
  'uses a remote on a configured host directly, although another host has it as ssh_host (auth status prints %s)',
  async (_, defaultHost) => {
    addRemote('origin', `git@${apiHost}:demo/sample.git`)
    mockGlab({
      sshHosts: { [apiHost]: apiHost, [otherApiHost]: apiHost },
      expiredHosts: [otherApiHost],
      defaultHost,
      projects: { [apiHost]: ['demo/sample'] },
      unreachableHosts: [apiHost, otherApiHost]
    })
    const resolve = async () => getProjectRef(repoPath, await getGlabKnownHosts())

    const refs = [await resolve(), await resolve(), await resolve()]

    const projectRef = { host: apiHost, path: 'demo/sample' }
    expect(refs).toEqual([projectRef, projectRef, projectRef])
    expect(calls).toEqual([])
  }
)

it('does not write to a verified host until every other mapped host has answered', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  addRemote('upstream', remote('demo/sample'))
  addRemote('origin', remote('fork/sample'))
  const fixture: GlabFixture = {
    sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
    projects: { [apiHost]: ['demo/sample', 'fork/sample'] },
    unreachableHosts: [otherApiHost]
  }
  mockGlab(fixture)

  expect((await createIssue(repoPath, 'Sample issue', 'Body')).ok).toBe(false)
  expect(calls.filter((call) => call.includes('POST'))).toEqual([])

  fixture.unreachableHosts = []
  vi.setSystemTime(Date.now() + 15_000)
  expect((await createIssue(repoPath, 'Sample issue', 'Body')).ok).toBe(true)
  expect(calls.filter((call) => call.includes('POST'))).toEqual([
    `api POST projects/demo%2Fsample/issues @${apiHost}`
  ])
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
  expect(calls.filter((call) => !call.startsWith('project '))).toEqual([
    'api projects/:fullpath/merge_requests @cwd'
  ])
})

it('falls back to origin when the upstream SSH project is not verified', async () => {
  addRemote('upstream', remote('missing/sample'))
  addRemote('origin', remote('demo/sample'))
  mockGlab({ sshHosts: { [apiHost]: sshHost }, projects: { [apiHost]: ['demo/sample'] } })

  const issues = await listIssues(repoPath)

  expect(issues.items.map(({ number }) => number)).toEqual([42])
})

it.each([undefined, 'upstream'] as const)(
  'never writes to origin while the upstream SSH project cannot be confirmed (preference %s)',
  async (preference) => {
    addRemote('upstream', remote('team/sample'))
    addRemote('origin', remote('fork/sample'))
    mockGlab({
      sshHosts: { [apiHost]: sshHost, [otherApiHost]: sshHost },
      projects: { [apiHost]: ['team/sample', 'fork/sample'] },
      failingProjects: ['team/sample']
    })

    const result = await createIssue(repoPath, 'Sample issue', 'Body', preference)

    expect(result.ok).toBe(false)
    expect(calls.filter((call) => call.includes('POST'))).toEqual([])
  }
)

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

it.each([
  ['a dotless alias', 'gitlab-work', apiHost, apiHost],
  ['an alias with a dot and capitals', 'GitLab.com-Work', 'altssh.gitlab.com', 'gitlab.com'],
  ['an alias of an ssh_host', 'gitlab-ssh', sshHost, apiHost],
  ['a signed-in host whose HostName is another address', 'gitlab', '10.0.0.5', 'gitlab']
])('finds the project behind %s', async (_, alias, hostname, host) => {
  const url = `git@${alias}:demo/sample.git`
  addRemote('origin', url)
  mockSshConfig({ [alias]: hostname })
  mockGlab({
    sshHosts: { 'gitlab.com': '', [apiHost]: sshHost, gitlab: '' },
    projects: { 'gitlab.com': ['demo/sample'], [apiHost]: ['demo/sample'] }
  })
  const project = { host, path: 'demo/sample' }

  expect(await getProjectRef(repoPath, await getGlabKnownHosts())).toEqual(project)
  expect(
    await resolveReviewSourceProject({
      repoPath,
      target: project,
      urls: [url],
      localGitOptions: {}
    })
  ).toEqual({ project, id: 5 })
})

it.each([
  [apiHost, 'gitlab-wild-work', 'gitlab.com'],
  ['gitlab.com', 'gitlab-wild-public', apiHost]
])(
  'names %s behind an alias that glab itself would send elsewhere',
  async (host, alias, inferredHost) => {
    addRemote('origin', `git@${alias}:demo/sample.git`)
    mockSshConfig({ [alias]: host })
    mockGlab({ sshHosts: { 'gitlab.com': '', [apiHost]: '' }, projects: {}, inferredHost })

    await listIssues(repoPath)
    await addIssueComment(repoPath, 42, 'Comment')
    await closeMR(repoPath, 43)

    expect(calls).toEqual([
      `api projects/demo%2Fsample/issues @${host}`,
      `api POST projects/demo%2Fsample/issues/42/notes @${host}`,
      `mr close @${host}`
    ])
  }
)

it('reads a review source behind an alias from the target host', async () => {
  mockSshConfig({ 'gitlab-wild-source': apiHost })
  mockGlab({
    sshHosts: { [apiHost]: '' },
    projects: { [apiHost]: ['demo/sample'] },
    inferredHost: 'gitlab.com'
  })
  const project = { host: apiHost, path: 'demo/sample' }

  expect(
    await resolveReviewSourceProject({
      repoPath,
      target: project,
      urls: ['git@gitlab-wild-source:demo/sample.git'],
      localGitOptions: {}
    })
  ).toEqual({ project, id: 5 })
})

it('does not read an http host as an SSH alias', async () => {
  addRemote('origin', 'http://gitlab-http/demo/sample.git')
  mockSshConfig({ 'gitlab-http': apiHost })
  mockGlab({ sshHosts: { [apiHost]: '' }, projects: { [apiHost]: ['demo/sample'] } })

  expect(await getProjectRef(repoPath, await getGlabKnownHosts())).toBeNull()
})

it.each([
  ['the port GitLab names', 2222, [], { host: apiHost, path: 'demo/sample' }],
  ['the port of another forge on that hostname', 3022, [], null],
  ['a port that GitLab cannot confirm', 2222, [apiHost], null]
])('checks an alias to %s', async (_, port, unreachableHosts, project) => {
  addRemote('origin', `git@forge-${port}:demo/sample.git`)
  mockSshConfig({ [`forge-${port}`]: `${apiHost}:${port}` })
  mockGlab({
    sshHosts: { [apiHost]: '' },
    projects: { [apiHost]: ['demo/sample'] },
    sshPort: 2222,
    unreachableHosts
  })

  expect(await getProjectRef(repoPath, await getGlabKnownHosts())).toEqual(project)
})

it.each([
  ['a mirror', [`git@${apiHost}:me/app.git`, 'git@mirror.home:backups/app.git'], 5],
  ['the only source', ['git@mirror.home:me/app.git'], 'Review source is unavailable'],
  ['a dotless source', ['git@mirror-home:me/app.git'], 'Review source alias is unresolved'],
  ['the same path', ['git@mirror.home:me/app.git', `git@${apiHost}:me/app.git`], 5],
  ["GitLab's own port", ['git@gitlab-own-port:me/app.git'], 5],
  ['an unreadable mirror', ['git@mirror.work:corp/hidden.git', `git@${apiHost}:me/app.git`], 5],
  ['a mirror on a dotless host', [`git@${apiHost}:me/app.git`, 'git@nas.home.lan:me/app.git'], 5]
])('finds the review source among SSH aliases: %s', async (_, urls, expected) => {
  mockSshConfig({
    'mirror.home': `${apiHost}:3022`,
    'mirror-home': `${apiHost}:3022`,
    'mirror.work': apiHost,
    'nas.home.lan': 'nas',
    'gitlab-own-port': `${apiHost}:2222`
  })
  mockGlab({
    sshHosts: { [apiHost]: '' },
    projects: { [apiHost]: ['me/app'] },
    sshPort: 2222
  })
  const project = { host: apiHost, path: 'me/app' }
  const source = resolveReviewSourceProject({
    repoPath,
    target: project,
    urls,
    localGitOptions: {}
  })

  await (typeof expected === 'number'
    ? expect(source).resolves.toEqual({ project, id: expected })
    : expect(source).rejects.toThrow(expected))
})

it('retries an alias whose SSH config could not be read', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  addRemote('origin', 'git@gitlab-retry:demo/sample.git')
  addRemote('fork', 'https://gitlab.com/me/sample.git')
  mockSshConfig({ 'gitlab-retry': null })
  mockGlab({
    sshHosts: { 'gitlab.com': '', [apiHost]: '' },
    projects: { [apiHost]: ['demo/sample'] }
  })
  const knownHosts = await getGlabKnownHosts()

  expect(await getProjectRef(repoPath, knownHosts)).toBeNull()

  mockSshConfig({ 'gitlab-retry': apiHost })
  vi.setSystemTime(Date.now() + 5_001)
  expect(await getProjectRef(repoPath, knownHosts)).toEqual({ host: apiHost, path: 'demo/sample' })

  mockSshConfig({ 'gitlab-retry': null })
  vi.setSystemTime(Date.now() + 5 * 60_001)
  expect(await getIssueProjectRef(repoPath, knownHosts)).toBeNull()
})
