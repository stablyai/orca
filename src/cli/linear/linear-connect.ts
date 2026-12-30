import { readSecretFromStdin } from '../arguments/stdin-secret'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { describeRemoteServerSelection } from '../hosts/remote-server-selection'
import { linearConnectCommand, linearConnectOnServerSteps } from './linear-not-connected-recovery'

// Linear API keys are about 50 characters; the cap only stops a wrong file from being sent.
const LINEAR_API_KEY_MAX_LENGTH = 1024

// Same RPC as Settings > Integrations > Linear; the key is saved on this host.
export const runLinearConnect: CommandHandler = async ({ client, flags, json }) => {
  const server = describeRemoteServerSelection(flags)
  if (server) {
    // The server refuses a pairing's CLI; stop before the key is read or sent.
    throw new RuntimeClientError('linear_connect_on_server', linearConnectOnServerSteps(server))
  }
  const apiKey = await readSecretFromStdin({
    label: 'key',
    name: 'a Linear API key',
    pipeExample: linearConnectCommand(),
    maxLength: LINEAR_API_KEY_MAX_LENGTH
  })
  const response = await client.call('linear.connect', { apiKey })
  if (!response.result.ok) {
    // The provider's error may quote what it was sent.
    const reason = response.result.error.split(apiKey).join('<key>')
    throw new RuntimeClientError('linear_connect_failed', `Could not connect Linear: ${reason}`)
  }
  // A host without a keyring (headless Linux) saves the key unsealed; Settings warns, so does this.
  // The key is already saved; a failed status read only loses the unsealed note.
  const status = json ? null : await client.call('linear.status').catch(() => null)
  const unsealed =
    status?.result.credentialProtection === 'plaintext'
      ? ' It is saved unencrypted: this host cannot seal secrets.'
      : ''
  printResult(response, json, (result) => {
    if (!result.ok) {
      return ''
    }
    const account = result.workspace ?? result.viewer
    return `Connected Linear workspace ${account.organizationName} as ${account.email ?? account.displayName} on the Orca host this command reached.${unsealed}`
  })
}
