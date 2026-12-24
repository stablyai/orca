import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import {
  readTerminalUserInputAtForLeaf,
  recordTerminalUserInputForLeaf
} from '../terminal-input-activity'

const lastDropPaste = new WeakMap<PtyTransport, { at: number | undefined; typedAt?: number }>()

/** Last user input in the pane, looking past paths a drop pasted so overlapping uploads all land. */
export function readTerminalTypedAt(
  tabId: string,
  leafId: string,
  transport: PtyTransport
): number | undefined {
  const inputAt = readTerminalUserInputAtForLeaf(tabId, leafId)
  const paste = lastDropPaste.get(transport)
  return paste && paste.at === inputAt ? paste.typedAt : inputAt
}

export function recordTerminalDropPaste(
  tabId: string,
  leafId: string,
  transport: PtyTransport
): void {
  const typedAt = readTerminalTypedAt(tabId, leafId, transport)
  recordTerminalUserInputForLeaf(tabId, leafId)
  lastDropPaste.set(transport, { at: readTerminalUserInputAtForLeaf(tabId, leafId), typedAt })
}
