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
  it('never echoes a pairing code', () => {
    const text = format([['pairing-code', 'orca://pair?code=secret']])
    expect(text).not.toContain('secret')
  })
})
