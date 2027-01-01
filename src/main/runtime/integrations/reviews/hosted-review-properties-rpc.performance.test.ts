// #70642: label candidates need one paginated gh process or one glab process per page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../../../git/command-runner/hosted-cli/glab-exec-file'
import { _resetKnownHostsCache } from '../../../gitlab/projects/gitlab-known-host-probe'
import { readHostedReviewLabelCandidates } from './runtime-hosted-review-properties'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const deps = {
  resolveRepo: async () => ({
    id: 'local',
    path: '/local/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0
  }),
  getExecutionOptions: () => undefined
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('GITLAB_HOST', undefined)
  _resetKnownHostsCache()
})

afterEach(() => {
  _resetKnownHostsCache()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('uses one gh process for 10 or 100 labels', async () => {
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) => {
        const stdout = Array.from({ length: size }, (_, i) =>
          JSON.stringify({ name: `l-${i}`, color: 'abcdef' })
        ).join('\n')
        vi.mocked(ghExecFileAsync).mockImplementation(
          io.wrap('rpc', async () => ({ stdout, stderr: '' }))
        )
      },
      async (_, size) => {
        await expect(
          readHostedReviewLabelCandidates(deps, {
            repo: 'local',
            target: {
              provider: 'github',
              number: 7,
              prRepo: { host: 'github.com', owner: 'upstream', repo: 'app' }
            }
          })
        ).resolves.toHaveLength(size)
      },
      { io, n: 10, ceiling: { fs: 0, rpc: 1, sql: 0 } }
    )
  } finally {
    io.restore()
  }
})

it('uses one glab process per page without repeating authentication probes', async () => {
  const io = countIo()
  try {
    let pages = 1
    vi.mocked(glabExecFileAsync).mockImplementation(
      io.wrap('rpc', async (args: string[]) => {
        if (args[0] === 'auth') {
          return { stdout: 'gitlab.example:8443:\n', stderr: '' }
        }
        const page = Number(args.at(-1)?.match(/[?&]page=(\d+)/)?.[1] ?? '1')
        const next = page < pages ? String(page + 1) : ''
        return {
          stdout: `HTTP/1.1 200 OK\r\nX-Next-Page: ${next}\r\n\r\n[{"name":"label-${page}","color":"#111111"}]`,
          stderr: ''
        }
      })
    )
    const read = () =>
      readHostedReviewLabelCandidates(deps, {
        repo: 'local',
        target: {
          provider: 'gitlab',
          number: 7,
          projectRef: { host: 'gitlab.example:8443', path: 'team/app' }
        }
      })
    await read()
    for (const size of [1, 10]) {
      pages = size
      const before = io.read()
      await expect(read()).resolves.toHaveLength(size)
      expect(io.delta(before)).toEqual({ fs: 0, rpc: size, sql: 0 })
    }
  } finally {
    io.restore()
  }
})
