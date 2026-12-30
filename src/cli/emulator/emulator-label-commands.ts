import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { axTreeOrientation, requireSingleAxMatch } from './emulator-ax-match'
import { EMULATOR_AX_FRAME_TAP_CAPABILITY } from '#shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { assertHostCapability } from '../accounts/host-sign-in-driver'
import { readStartedAxTree, waitForAxLabel } from './emulator-label-wait'

const DEFAULT_WAIT_MS = 10_000
// One stuck read must not use up the whole wait.
const WAIT_HOST_READ_TIMEOUT_MS = 5_000

export const tapEmulatorLabel: CommandHandler = async (ctx) => {
  const { flags, client, cwd, json } = ctx
  const label = getPresentNonBlankStringFlag(flags, 'label') ?? ''
  if (flags.has('x') || flags.has('y')) {
    throw new RuntimeClientError('invalid_argument', 'Pass either --label or <x> <y>, not both')
  }
  await assertHostCapability(
    ctx,
    EMULATOR_AX_FRAME_TAP_CAPABILITY,
    'The Orca running these emulators is too old for `emulator tap --label`. Nothing was sent; update Orca there and try again.'
  )
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  // A screen transition can interrupt AX. Only repeat the read, never the tap.
  const tree = await readStartedAxTree(() => client.call('emulator.ax', target), DEFAULT_WAIT_MS)
  const { x, y } = requireSingleAxMatch(tree.result, label)
  const axOrientation = axTreeOrientation(tree.result)
  const tapped = await client.call('emulator.tap', { x, y, axOrientation, ...target })
  printResult({ ...tapped, result: { ok: true, x, y } }, json, () => `Tapped "${label}"`)
}

export const waitForEmulatorLabel: CommandHandler = async (ctx) => {
  const { flags, client, cwd, json } = ctx
  const label = getRequiredStringFlag(flags, 'label')
  const timeoutMs = getOptionalPositiveIntegerFlag(flags, 'timeout-ms') ?? DEFAULT_WAIT_MS
  const gone = flags.get('gone') === true
  await assertHostCapability(
    ctx,
    EMULATOR_AX_FRAME_TAP_CAPABILITY,
    'The Orca running these emulators is too old for `emulator wait`. Nothing was sent; update Orca there and try again.'
  )
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const readTree = (readTimeoutMs: number) =>
    client.call(
      'emulator.ax',
      { ...target, readTimeoutMs: WAIT_HOST_READ_TIMEOUT_MS },
      { timeoutMs: readTimeoutMs }
    )
  const found = await waitForAxLabel(readTree, label, { timeoutMs, gone })
  printResult({ ...found, result: { ok: true } }, json, () =>
    gone ? `"${label}" is gone` : `"${label}" is on screen`
  )
}
