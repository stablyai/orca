import { describe, expect, it } from 'vitest'
import { buildObservedSetupCommand } from './observed-setup-command'
import { SETUP_COMPLETION_TOKEN_ENV, takeSetupCompletionToken } from './setup-completion-marker'

describe('buildObservedSetupCommand', () => {
  it('encodes the Windows script as PowerShell expects, with the token in its marker', () => {
    const { command, env } = buildObservedSetupCommand('C:\\r\\setup.cmd', 'windows', 'tok-1')
    const encoded = command.split('-EncodedCommand ')[1]!
    const script = Buffer.from(encoded, 'base64').toString('utf16le')
    expect(script).toContain('__ORCA_SETUP_COMPLETE__:tok-1:')
    expect(script).toContain('exit $status')
    expect(env).toEqual({ ORCA_SETUP_RUNNER_PATH: expect.any(String) })
  })

  it('prints the POSIX status under the token and keeps the shell alive', () => {
    const { command } = buildObservedSetupCommand('/tmp/setup.sh', 'posix', 'tok-1')
    expect(command).toMatch(/^bash -c /)
    expect(command).toContain('__ORCA_SETUP_COMPLETE__:tok-1:%s')
  })
})

describe('takeSetupCompletionToken', () => {
  it('removes the token from the env a shell would inherit', () => {
    const taken = takeSetupCompletionToken({ A: '1', [SETUP_COMPLETION_TOKEN_ENV]: 'tok' })
    expect(taken).toEqual({ env: { A: '1' }, token: 'tok' })
  })

  it('leaves an env without a token as it was', () => {
    const env = { A: '1' }
    expect(takeSetupCompletionToken(env)).toEqual({ env, token: undefined })
    expect(takeSetupCompletionToken(undefined)).toEqual({ env: undefined, token: undefined })
  })
})
