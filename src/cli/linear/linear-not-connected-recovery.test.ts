import { describe, expect, it } from 'vitest'
import { formatCliError } from '../output/cli-error'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { describeRemoteServerSelection } from '../hosts/remote-server-selection'

const notConnected = new RuntimeRpcFailureError({
  id: '1',
  ok: false,
  error: {
    code: 'linear_not_connected',
    message: 'Linear is not connected on this Orca host.',
    data: { nextSteps: ['Connect Linear on this host, then retry the search.'] }
  }
})

function format(flags: [string, string][], env: NodeJS.ProcessEnv = {}): string {
  return formatCliError(notConnected, {
    commandPath: ['linear', 'search'],
    remoteServer: describeRemoteServerSelection(new Map(flags), env)
  })
}

describe('linear_not_connected recovery', () => {
  it('names the paired server and the command to run on it', () => {
    const text = format([['environment', 'build-vm']])
    expect(text).toContain('selected by --environment build-vm')
    // The Settings card changes the host its Host menu names, so the text must say to pick it.
    expect(text).toContain(
      'Settings > Integrations > Linear, with that server picked in the Host menu'
    )
    // Run on the server: `local` overrides a pairing its shell inherits, and no binary name is assumed.
    expect(text).toContain('`linear connect --environment local`')
    expect(text).not.toMatch(/orca(-ide)? linear connect/)
    // The server's shell may differ from this one's, so no pipeline is printed for it.
    expect(text).not.toMatch(/printf|\$env:/)
  })

  it('never echoes a pairing code', () => {
    const text = format([['pairing-code', 'orca://pair?code=secret']])
    expect(text).not.toContain('secret')
  })

  it('adds nothing for the local host or an explicit local route', () => {
    const expected =
      'Linear is not connected on this Orca host.\nNext step: Connect Linear on this host, then retry the search.'
    expect(format([])).toBe(expected)
    expect(format([['environment', 'local']], { ORCA_ENVIRONMENT: 'build-vm' })).toBe(expected)
  })
})
