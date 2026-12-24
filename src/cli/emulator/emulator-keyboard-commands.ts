import { getFlagOrStdinPayload } from '../arguments/flag-or-stdin-payload'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  normalizeEmulatorKeyName,
  unknownEmulatorKeyMessage
} from '../../shared/emulator/emulator-key-name'
import {
  EMULATOR_KEY_CAPABILITY,
  EMULATOR_SENSITIVE_TEXT_CAPABILITY
} from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { requireEmulatorHostCapability } from './emulator-host-capability'

export const typeEmulatorText: CommandHandler = async ({ flags, client, cwd, json }) => {
  const sensitive = flags.has('text-stdin')
  const text = await getFlagOrStdinPayload(flags, 'text', { trimTrailingNewline: true })
  if (sensitive) {
    await requireEmulatorHostCapability(
      client,
      EMULATOR_SENSITIVE_TEXT_CAPABILITY,
      'type --text-stdin'
    )
  }
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const res = await client.call('emulator.type', {
    text,
    ...(sensitive ? { sensitive } : {}),
    ...target
  })
  printResult(res, json, () => 'Typed text')
}

export const pressEmulatorKey: CommandHandler = async ({ flags, client, cwd, json }) => {
  const rawKey = getRequiredStringFlag(flags, 'key')
  const key = normalizeEmulatorKeyName(rawKey)
  if (!key) {
    throw new RuntimeClientError('invalid_argument', unknownEmulatorKeyMessage(rawKey))
  }
  await requireEmulatorHostCapability(client, EMULATOR_KEY_CAPABILITY, 'emulator key')
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const res = await client.call('emulator.key', { key, ...target })
  printResult(res, json, () => `Pressed ${key}`)
}
