import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

describe('computer --json failures on stderr', () => {
  it('prints one summary line to stderr while stdout keeps the JSON envelope', async () => {
    vi.stubEnv('ORCA_CLI_COMMAND', 'orca')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await runCliMain(['computer', 'list-windows', '--pid', '1', '--json'], process.cwd())

    expect(process.exitCode).toBe(1)
    expect(log).toHaveBeenCalledTimes(1)
    const response = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(response).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(error.mock.calls).toEqual([
      [`orca computer list-windows: invalid_argument: ${response.error.message}`]
    ])
  })

  it('leaves non-JSON failures unchanged', async () => {
    vi.stubEnv('ORCA_CLI_COMMAND', 'orca')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await runCliMain(['computer', 'list-windows', '--pid', '1'], process.cwd())

    expect(process.exitCode).toBe(1)
    expect(log).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledTimes(1)
    const text = String(error.mock.calls[0]?.[0])
    expect(text).toContain('Unknown flag --pid')
    expect(text).not.toContain('orca computer list-windows: invalid_argument:')
  })
})
