import { getFlagOrStdinPayload } from '../arguments/flag-or-stdin-payload'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeCallOptions } from '../runtime/connection/types'
import { RuntimeClientError } from '../runtime/connection/types'
import { EMULATOR_SENSITIVE_TEXT_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'

export const typeEmulatorText: CommandHandler = async ({ flags, client, cwd, json }) => {
  const sensitive = flags.has('text-stdin')
  const text = await getFlagOrStdinPayload(flags, 'text', { trimTrailingNewline: true })
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const params = { text, ...(sensitive ? { sensitive } : {}), ...target }
  const res = await client.call(
    'emulator.type',
    params,
    sensitive ? sensitiveTextCallOptions(params) : undefined
  )
  printResult(res, json, () => 'Typed text')
}

/** Checked on the connection that sends the text: an older host would put it in process arguments. */
export function sensitiveTextCallOptions(params: unknown): RuntimeCallOptions {
  return {
    requestSelection: {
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
