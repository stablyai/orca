import type {
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../shared/miotsu/miotsu-credential-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatMiotsuDisconnect,
  formatMiotsuStatus,
  formatMiotsuStatusList,
  formatMiotsuVerification
} from './miotsu-format'

const TOKEN_ENV = 'KAIRO_MIOTSU_TOKEN'
const MAX_TOKEN_LENGTH = 4096

export const MIOTSU_HANDLERS: Record<string, CommandHandler> = {
  'miotsu connect': async ({ client, flags, json }) => {
    const baseUrl = getRequiredStringFlag(flags, 'url')
    const token = await readMiotsuToken()
    const account = getOptionalStringFlag(flags, 'account')
    const expiresAt = getOptionalStringFlag(flags, 'expires-at')
    const response = await client.call<MiotsuConnectResult>('miotsu.connect', {
      baseUrl,
      token,
      ...(account === undefined ? {} : { account }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(flags.get('allow-loopback-http') === true ? { allowLoopbackHttp: true } : {}),
      ...(flags.get('confirm-api-origin') === true ? { confirmApiOrigin: true } : {}),
      ...(flags.get('confirm-authentication') === true ? { confirmAuthentication: true } : {})
    })
    if (!response.result.ok) {
      throw new RuntimeClientError(response.result.error.code, response.result.error.message)
    }
    printResult(response, json, (result) => (result.ok ? formatMiotsuStatus(result.status) : ''))
  },
  'miotsu status': async ({ client, flags, json }) => {
    const account = getOptionalStringFlag(flags, 'account')
    const response = await client.call<MiotsuStatusResult>(
      'miotsu.status',
      account === undefined ? {} : { account }
    )
    if (!response.result.ok) {
      throw new RuntimeClientError(response.result.error.code, response.result.error.message)
    }
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuStatusList(result.connections, result.credentialProtection) : ''
    )
  },
  'miotsu disconnect': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuDisconnectResult>(
      'miotsu.disconnect',
      selection(flags)
    )
    if (!response.result.ok) {
      throw new RuntimeClientError(response.result.error.code, response.result.error.message)
    }
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuDisconnect(result.connection, result.revoked) : ''
    )
  },
  'miotsu verify': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuVerifyResult>('miotsu.verify', selection(flags))
    if (!response.result.ok) {
      throw new RuntimeClientError(response.result.error.code, response.result.error.message)
    }
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuVerification(result.verification) : ''
    )
  }
}

async function readMiotsuToken(): Promise<string> {
  const fromEnvironment = process.env[TOKEN_ENV]?.trim()
  if (fromEnvironment) {
    return fromEnvironment
  }
  return readApiKeyFromStdin({
    name: 'a Miotsu integration token',
    pipeExample: `printf %s "$${TOKEN_ENV}" | kairo miotsu connect <url>`,
    maxLength: MAX_TOKEN_LENGTH
  })
}

function selection(flags: Map<string, string | boolean>): {
  installationId?: string
  apiOrigin?: string
  account?: string
} {
  const installationId = getOptionalStringFlag(flags, 'installation')
  const apiOrigin = getOptionalStringFlag(flags, 'origin')
  const account = getOptionalStringFlag(flags, 'account')
  return {
    ...(installationId === undefined ? {} : { installationId }),
    ...(apiOrigin === undefined ? {} : { apiOrigin }),
    ...(account === undefined ? {} : { account })
  }
}
