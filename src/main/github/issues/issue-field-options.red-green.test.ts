import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { listLabels } from './issue-field-options'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

it('surfaces repository label loading failures', async () => {
  vi.mocked(ghExecFileAsync).mockRejectedValueOnce(new Error('GitHub is unavailable'))

  await expect(
    listLabels(
      '/repo',
      undefined,
      undefined,
      {},
      { owner: 'acme', repo: 'widgets', host: 'github.com' }
    )
  ).rejects.toThrow('GitHub is unavailable')
})
