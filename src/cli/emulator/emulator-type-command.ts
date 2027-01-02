import { getFlagOrStdinPayload } from '../arguments/flag-or-stdin-payload'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeCallOptions } from '../runtime/connection/types'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  EMULATOR_ON_SCREEN_TEXT_CAPABILITY,
  EMULATOR_SENSITIVE_TEXT_CAPABILITY
} from '#shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'

export const typeEmulatorText: CommandHandler = async ({ flags, client, cwd, json }) => {
  const sensitive = flags.has('text-stdin')
  const onScreen = flags.has('on-screen')
  const text = await getFlagOrStdinPayload(flags, 'text', { trimTrailingNewline: true })
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const params = {
    text,
    ...(sensitive ? { sensitive } : {}),
    ...(onScreen ? { onScreen } : {}),
    ...target
  }
  const required = [
    ...(sensitive
      ? [{ flag: '--text-stdin', capability: EMULATOR_SENSITIVE_TEXT_CAPABILITY }]
      : []),
    ...(onScreen ? [{ flag: '--on-screen', capability: EMULATOR_ON_SCREEN_TEXT_CAPABILITY }] : [])
  ]
  const res =
    required.length > 0
      ? await sendCheckedText(client, params, required)
      : await client.call('emulator.type', params)
  printResult(res, json, () => 'Typed text')
}

type RequiredCapability = { flag: string; capability: string }

async function sendCheckedText(
  client: RuntimeClient,
  params: unknown,
  required: RequiredCapability[]
) {
  let sent = false
  try {
    return await client.call(
      'emulator.type',
      params,
      checkedTextCallOptions(params, required, () => (sent = true))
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

/** Checked on the connection that sends the text: an older host drops the flag and enters the text its old way. */
function checkedTextCallOptions(
  params: unknown,
  required: RequiredCapability[],
  onDispatch: () => void
): RuntimeCallOptions {
  return {
    requestSelection: {
      onDispatch,
      separateSocketRefusal: `\`emulator type ${required[0].flag}\` cannot go through a paired machine's WSL host. Nothing was sent; run it inside that WSL host.`,
      paramsForStatus: (status) => {
        const capabilities =
          typeof status === 'object' &&
          status !== null &&
          'capabilities' in status &&
          Array.isArray(status.capabilities)
            ? status.capabilities
            : []
        const missing = required.find(({ capability }) => !capabilities.includes(capability))
        if (missing) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            `The Orca running these emulators is too old for \`emulator type ${missing.flag}\`. Nothing was sent; update Orca there and try again.`
          )
        }
        return params
      }
    }
  }
}
