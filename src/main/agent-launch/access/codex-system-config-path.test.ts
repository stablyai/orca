import { afterEach, expect, it, vi } from 'vitest'
import * as host from '@orca/process-host'
import { codexSystemConfigPath } from './codex-system-config-path'

afterEach(() => vi.restoreAllMocks())

it('retries failed known-folder resolution and shares only a successful host location', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const valid = { stdout: 'D:\\System Data', stderr: '', code: 0, timedOut: false, signal: null }
  const lookup = vi.spyOn(host, 'runProcess').mockResolvedValue({ ...valid, timedOut: true })
  await expect(codexSystemConfigPath().catch(() => null)).resolves.toBeNull()
  let complete: ((result: typeof valid) => void) | undefined
  lookup
    .mockImplementationOnce(() => new Promise((resolve) => (complete = resolve)))
    .mockRejectedValue(new Error('a subsequent lookup cannot establish a directory'))
  const first = codexSystemConfigPath()
  const concurrent = codexSystemConfigPath()
  complete!(valid)
  await expect(Promise.all([first, concurrent])).resolves.toEqual([
    'D:\\System Data\\OpenAI\\Codex\\config.toml',
    'D:\\System Data\\OpenAI\\Codex\\config.toml'
  ])
  await expect(codexSystemConfigPath()).resolves.toBe('D:\\System Data\\OpenAI\\Codex\\config.toml')
})
