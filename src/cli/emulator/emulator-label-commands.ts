import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { axTreeOrientation, requireSingleAxMatch } from './emulator-ax-match'
import { EMULATOR_AX_FRAME_TAP_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { requireEmulatorHostCapability } from './emulator-host-capability'
import { waitForAxLabel } from './emulator-label-wait'

const DEFAULT_WAIT_MS = 10_000

export const tapEmulatorLabel: CommandHandler = async ({ flags, client, cwd, json }) => {
  const label = getPresentNonBlankStringFlag(flags, 'label') ?? ''
  if (flags.has('x') || flags.has('y')) {
    throw new RuntimeClientError('invalid_argument', 'Pass either --label or <x> <y>, not both')
  }
  await requireEmulatorHostCapability(client, EMULATOR_AX_FRAME_TAP_CAPABILITY, 'tap --label')
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const tree = await client.call('emulator.ax', target)
  const { x, y } = requireSingleAxMatch(tree.result, label)
  const axOrientation = axTreeOrientation(tree.result)
  const tapped = await client.call('emulator.tap', { x, y, axOrientation, ...target })
  printResult({ ...tapped, result: { ok: true, x, y } }, json, () => `Tapped "${label}"`)
}

export const waitForEmulatorLabel: CommandHandler = async ({ flags, client, cwd, json }) => {
  const label = getRequiredStringFlag(flags, 'label')
  const timeoutMs = getOptionalPositiveIntegerFlag(flags, 'timeout-ms') ?? DEFAULT_WAIT_MS
  const gone = flags.get('gone') === true
  await requireEmulatorHostCapability(client, EMULATOR_AX_FRAME_TAP_CAPABILITY, 'emulator wait')
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const readTree = (readTimeoutMs: number) =>
    client.call('emulator.ax', target, { timeoutMs: readTimeoutMs })
  const found = await waitForAxLabel(readTree, label, { timeoutMs, gone })
  printResult({ ...found, result: { ok: true } }, json, () =>
    gone ? `"${label}" is gone` : `"${label}" is on screen`
  )
}
