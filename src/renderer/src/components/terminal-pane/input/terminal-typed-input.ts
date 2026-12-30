import type { PtyTransport } from '../pty-transport/pty-transport-types'
import {
  readTerminalUserInputAtForLeaf,
  recordTerminalUserInputForLeaf
} from './terminal-input-activity'

const lastUntypedInput = new WeakMap<PtyTransport, { at: number | undefined; typedAt?: number }>()

/** Last user input in the pane, looking past clicks and paths a drop pasted: neither is a typed draft. */
export function readTerminalTypedAt(
  tabId: string,
  leafId: string,
  transport: PtyTransport
): number | undefined {
  const inputAt = readTerminalUserInputAtForLeaf(tabId, leafId)
  const untyped = lastUntypedInput.get(transport)
  return untyped && untyped.at === inputAt ? untyped.typedAt : inputAt
}

export function recordTerminalUntypedInput(
  tabId: string,
  leafId: string,
  transport: PtyTransport
): void {
  const typedAt = readTerminalTypedAt(tabId, leafId, transport)
  recordTerminalUserInputForLeaf(tabId, leafId)
  markLastTerminalInputUntyped(tabId, leafId, transport, typedAt)
}

/** For input already recorded as typing; `typedAt` is when the user last typed before it. */
export function markLastTerminalInputUntyped(
  tabId: string,
  leafId: string,
  transport: PtyTransport,
  typedAt: number | undefined
): void {
  lastUntypedInput.set(transport, { at: readTerminalUserInputAtForLeaf(tabId, leafId), typedAt })
}
