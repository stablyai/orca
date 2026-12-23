import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { requireSingleAxMatch } from './emulator-ax-match'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { waitForAxLabel } from './emulator-label-wait'

const DEFAULT_WAIT_MS = 10_000

export const tapEmulatorLabel: CommandHandler = async ({ flags, client, cwd, json }) => {
  const label = getPresentNonBlankStringFlag(flags, 'label') ?? ''
  if (flags.has('x') || flags.has('y')) {
    throw new RuntimeClientError('invalid_argument', 'Pass either --label or <x> <y>, not both')
  }
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const tree = await client.call('emulator.ax', target)
  const { x, y } = requireSingleAxMatch(tree.result, label)
  const tapped = await client.call('emulator.tap', { x, y, fromAxFrame: true, ...target })
  printResult({ ...tapped, result: { ok: true, x, y } }, json, () => `Tapped "${label}"`)
}

export const waitForEmulatorLabel: CommandHandler = async ({ flags, client, cwd, json }) => {
  const label = getRequiredStringFlag(flags, 'label')
  const timeoutMs = getOptionalPositiveIntegerFlag(flags, 'timeout-ms') ?? DEFAULT_WAIT_MS
  const gone = flags.get('gone') === true
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const readTree = () => client.call('emulator.ax', target)
  const found = await waitForAxLabel(readTree, label, { timeoutMs, gone })
  printResult({ ...found, result: { ok: true } }, json, () =>
    gone ? `"${label}" is gone` : `"${label}" is on screen`
  )
}
