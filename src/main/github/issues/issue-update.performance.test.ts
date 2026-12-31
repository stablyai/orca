// #70642: editing labels must not trigger a provider refresh for every cached branch.
import { expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { readHostedReviewBranchCache } from '../../source-control/hosted-review-branch-cache'
import { updateIssue } from './issue-update'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

it('keeps branch lookups warm across successful and refused label edits', async () => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    const lookup = io.wrap('rpc', async () => null)
    await expectIoAtScale(
      async (size) => {
        const repoPath = `/repo-label-edit-${size}`
        const readAll = async () => {
          for (let i = 0; i < size; i++) {
            await readHostedReviewBranchCache(
              { repoPath, executionHostId: 'local', branch: `branch-${i}` },
              { headOid: null },
              lookup
            )
          }
        }
        const before = io.read()
        await readAll()
        expect(io.delta(before).rpc).toBe(size)
        return { repoPath, readAll }
      },
      async ({ repoPath, readAll }) => {
        const repository = { owner: 'acme', repo: 'project', host: 'github.com' }
        const edit = () =>
          updateIssue(repoPath, 42, { addLabels: ['bug'] }, null, {}, undefined, repository)
        vi.mocked(ghExecFileAsync).mockResolvedValueOnce({ stdout: '', stderr: '' })
        await expect(edit()).resolves.toMatchObject({ ok: true })
        await readAll()
        vi.mocked(ghExecFileAsync).mockRejectedValueOnce(new Error('gh: forbidden'))
        await expect(edit()).resolves.toMatchObject({ ok: false })
        await readAll()
      },
      { io, n: 50, ceiling: { fs: 0, rpc: 0, sql: 0 } }
    )
  } finally {
    io.restore()
    vi.useRealTimers()
  }
})
