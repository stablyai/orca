import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { crossKindNextSteps, resolveSshHostTargetId } from './host-selector-alternatives'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('preserves a paired name in cmd hints when cmd inherits SHELL', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  for (const key of [
    'ORCA_CLI_WSL_DISTRO',
    'ORCA_TERMINAL_WINDOWS_SHELL',
    'ORCA_WINDOWS_SHELL',
    'MSYSTEM'
  ]) {
    vi.stubEnv(key, undefined)
  }
  vi.stubEnv('PROMPT', '$P$G')
  vi.stubEnv('SHELL', 'C:/Program Files/Git/bin/bash.exe')
  const name = "Bob's$lab"
  const hints = () =>
    crossKindNextSteps(name, { environments: [{ id: 'lab', name }], sshTargets: [] }, 'ssh')
  expect(hints()[0]).toContain(`--environment "Bob's$lab"`)
  vi.stubEnv('ORCA_TERMINAL_WINDOWS_SHELL', 'powershell.exe')
  expect(hints()[0]).toContain(`--environment 'Bob''s$lab'`)
})

describe('resolveSshHostTargetId', () => {
  it('reports an unreachable host instead of an unknown SSH target', async () => {
    const client = new RuntimeClient('/mock/orca', undefined, null, null)
    vi.spyOn(client, 'call').mockRejectedValue(
      new RuntimeClientError('runtime_unavailable', 'Could not reach the Orca runtime.')
    )

    await expect(resolveSshHostTargetId(client, 'box', async () => [])).rejects.toMatchObject({
      code: 'runtime_unavailable'
    })
  })
})
