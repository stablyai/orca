import { afterEach, expect, it, vi } from 'vitest'
import { main } from './index'

afterEach(() => {
  vi.restoreAllMocks()
})

it('refuses a command after `--` on a command group, instead of printing its help and dropping it', async () => {
  const priorExitCode = process.exitCode
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (const argv of [
      ['keys', '--', 'echo', 'hi'],
      ['--', 'echo', 'hi']
    ]) {
      process.exitCode = undefined
      log.mockClear()
      error.mockClear()
      await main(argv)
      expect(process.exitCode).toBe(1)
      expect(error.mock.calls.flat().join('\n')).toContain('`--` is only used by `orca keys run`.')
      expect(log).not.toHaveBeenCalled()
    }
  } finally {
    process.exitCode = priorExitCode
  }
})
