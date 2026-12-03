import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { listIssues } from '../issues/gitlab-issue-queries'
import { listMergeRequests } from '../merge-requests/merge-request-list'
import { _resetKnownHostsCache } from './gitlab-known-host-probe'
import { _resetProjectRefCache } from './gitlab-project-ref-resolution'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const apiHost = 'gitlab.example.test'
const secondApiHost = 'other.example.test'
const sshHost = 'ssh.gitlab.example.test'
const remote = `git@${sshHost}:demo/sample.git`
let repoPath: string

beforeEach(async () => {
  _resetKnownHostsCache()
  _resetProjectRefCache()
  repoPath = await mkdtemp(join(tmpdir(), 'gitlab-split-host-'))
  execFileSync('git', ['init', '--quiet', repoPath])
  execFileSync('git', ['-C', repoPath, 'remote', 'add', 'origin', remote])
})

afterEach(async () => {
  await rm(repoPath, { recursive: true, force: true })
})

it.each([false, true])(
  'routes task reads only to a unique GitLab API host (ambiguous: %s)',
  async (ambiguous) => {
    const loggedIn = [apiHost, ...(ambiguous ? [secondApiHost] : [])]
    const apiRequests: string[] = []
    vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
      const reply = (stdout: string) => ({ stdout, stderr: '' })
      const [command, subcommand] = args
      if (command === 'auth' && subcommand === 'status') {
        const host = args[3]
        if (host && !loggedIn.includes(host)) {
          throw new Error('No login for this host')
        }
        return reply(loggedIn.map((host) => `Logged in to ${host} as demo-user`).join('\n'))
      }
      if (command === 'config' && subcommand === 'get') {
        return reply(loggedIn.includes(args[4]) ? sshHost : '')
      }
      if (command === 'api' && args[3] === apiHost) {
        const path = args[4]
        apiRequests.push(path)
        if (path === 'projects/demo%2Fsample') {
          return reply(
            JSON.stringify({ path_with_namespace: 'demo/sample', ssh_url_to_repo: remote })
          )
        }
        if (path.startsWith('projects/demo%2Fsample/issues?')) {
          return reply(JSON.stringify([{ iid: 42, title: 'Sample issue', state: 'opened' }]))
        }
        if (path.startsWith('projects/demo%2Fsample/merge_requests?')) {
          return reply(
            JSON.stringify([{ iid: 43, title: 'Sample merge request', state: 'opened' }])
          )
        }
      }
      apiRequests.push(args.join(' '))
      return reply('[]')
    })

    const [issues, mergeRequests] = await Promise.all([
      listIssues(repoPath),
      listMergeRequests(repoPath)
    ])
    if (ambiguous) {
      expect(issues.items).toEqual([])
      expect(mergeRequests.items).toEqual([])
      expect(apiRequests).toEqual([])
    } else {
      expect(issues.items.map(({ number }) => number)).toEqual([42])
      expect(mergeRequests.items.map(({ number, projectRef }) => ({ number, projectRef }))).toEqual(
        [{ number: 43, projectRef: { host: apiHost, path: 'demo/sample' } }]
      )
    }
  }
)
