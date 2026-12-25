import { getFlagOrStdinPayload } from '../arguments/flag-or-stdin-payload'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeCallOptions } from '../runtime/connection/types'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { EMULATOR_SENSITIVE_TEXT_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'

export const typeEmulatorText: CommandHandler = async ({ flags, client, cwd, json }) => {
  const sensitive = flags.has('text-stdin')
  const text = await getFlagOrStdinPayload(flags, 'text', { trimTrailingNewline: true })
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const params = { text, ...(sensitive ? { sensitive } : {}), ...target }
  const res = sensitive
    ? await sendSensitiveText(client, params)
    : await client.call('emulator.type', params)
  printResult(res, json, () => 'Typed text')
}

async function sendSensitiveText(client: RuntimeClient, params: unknown) {
  let sent = false
  try {
    return await client.call(
      'emulator.type',
      params,
      sensitiveTextCallOptions(params, () => (sent = true))
    )
  } catch (error) {
    // No reply leaves the outcome unknown, and the transport's own advice is to retry.
    if (sent && error instanceof RuntimeClientError && !(error instanceof RuntimeRpcFailureError)) {
      throw new RuntimeClientError(
        error.code,
        `${error.message} Some or all of the text may have been entered, so clear the field before you try again.`
      )
    }
    throw error
  }
}

/** Checked on the connection that sends the text: an older host would put it in process arguments. */
function sensitiveTextCallOptions(params: unknown, onDispatch: () => void): RuntimeCallOptions {
  return {
    requestSelection: {
      onDispatch,
      separateSocketRefusal:
        "`emulator type --text-stdin` cannot go through a paired machine's WSL host. Nothing was sent; run it inside that WSL host.",
      paramsForStatus: (status) => {
        const capabilities =
          typeof status === 'object' &&
          status !== null &&
          'capabilities' in status &&
          Array.isArray(status.capabilities)
            ? status.capabilities
            : []
        if (!capabilities.includes(EMULATOR_SENSITIVE_TEXT_CAPABILITY)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'The Orca running these emulators is too old for `emulator type --text-stdin`. Nothing was sent; update Orca there and try again.'
          )
        }
        return params
      }
    }
  }
}
