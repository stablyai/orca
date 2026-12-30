import type { ModalAccount, ModalContainer, ModalFailure } from '#shared/modal/modal-connection'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import type { CommandHandler } from '../dispatch/dispatch'
import { describeRemoteServerSelection } from '../hosts/remote-server-selection'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

// Modal token secrets are about 30 characters; the cap only stops a wrong file from being sent.
const MODAL_TOKEN_SECRET_MAX_LENGTH = 512

function connectCommand(): string {
  const pipe =
    process.platform === 'win32' ? '$env:MODAL_TOKEN_SECRET |' : 'printf %s "$MODAL_TOKEN_SECRET" |'
  return `${pipe} ${resolveInvokedCliCommand()} modal connect --token-id <ak-...>`
}

function describeFailure(failure: ModalFailure): string {
  return failure.detail ? `${failure.error}\n${failure.detail}` : failure.error
}

function describeAccount(account: ModalAccount): string {
  const workspace = account.workspace ? `workspace ${account.workspace}` : 'a Modal workspace'
  return account.identity ? `${workspace} as ${account.identity}` : workspace
}

export function formatModalContainers(containers: ModalContainer[]): string {
  if (containers.length === 0) {
    return 'No containers are running in this Modal environment.'
  }
  const rows = containers.map((container) =>
    [
      container.containerId,
      container.appName ?? container.appId ?? '-',
      container.startedAt ?? 'pending'
    ].join('  ')
  )
  return [
    ...rows,
    '',
    'Open a shell in one with `modal shell <container-id>`; that runs in the container you already pay for.'
  ].join('\n')
}

// The token is saved on the host this command reaches; each Orca host keeps its own.
const runModalConnect: CommandHandler = async ({ client, flags, json }) => {
  const server = describeRemoteServerSelection(flags)
  if (server) {
    // The server refuses a pairing's CLI; stop before the secret is read or sent.
    throw new RuntimeClientError(
      'modal_connect_on_server',
      `The paired Orca server selected by ${server.label} keeps its own Modal token. On the server itself, run the Orca CLI's \`modal connect --environment local\` with the token secret on stdin.`
    )
  }
  const tokenId = getRequiredStringFlag(flags, 'token-id')
  const tokenSecret = await readApiKeyFromStdin({
    name: 'a Modal token secret',
    pipeExample: connectCommand(),
    maxLength: MODAL_TOKEN_SECRET_MAX_LENGTH
  })
  const response = await client.call('modal.connect', { tokenId, tokenSecret })
  if (!response.result.ok) {
    throw new RuntimeClientError(
      'modal_connect_failed',
      `Could not connect Modal: ${describeFailure(response.result)}`
    )
  }
  printResult(response, json, (result) =>
    result.ok
      ? `Connected Modal ${describeAccount(result.account)} on the Orca host this command reached.`
      : ''
  )
}

export const MODAL_HANDLERS: Record<string, CommandHandler> = {
  'modal connect': runModalConnect,
  'modal status': async ({ client, json }) => {
    const response = await client.call('modal.status')
    printResult(response, json, (status) => {
      if (!status.connected) {
        return 'Modal is not connected on this Orca host.'
      }
      // A host without a keyring (headless Linux) saves the token unsealed.
      const unsealed =
        status.credentialProtection === 'plaintext'
          ? ' The token is saved unencrypted: this host cannot seal secrets.'
          : ''
      return status.check.ok
        ? `Connected to Modal ${describeAccount(status.check.account)}.${unsealed}`
        : `A Modal token is saved, but it could not be checked: ${describeFailure(status.check)}${unsealed}`
    })
  },
  'modal disconnect': async ({ client, json }) => {
    const response = await client.call('modal.disconnect')
    printResult(response, json, () => 'Removed the Modal token from this Orca host.')
  },
  'modal containers': async ({ client, flags, json }) => {
    const environment = getOptionalStringFlag(flags, 'modal-environment')
    const response = await client.call('modal.containers.list', environment ? { environment } : {})
    if (!response.result.ok) {
      throw new RuntimeClientError(
        `modal_${response.result.code}`,
        `Could not list Modal containers: ${describeFailure(response.result)}`
      )
    }
    printResult(response, json, (result) =>
      result.ok ? formatModalContainers(result.containers) : ''
    )
  }
}
