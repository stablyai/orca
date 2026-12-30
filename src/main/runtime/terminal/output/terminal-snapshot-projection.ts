import type { RuntimeTerminalProjection } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { loadHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  detectTerminalComposerDraft,
  isFramedTerminalComposerEmpty,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '#shared/terminal/input/terminal-composer-draft'
import { readRecognizedAgentComposerDraftFromContext } from '../input/agent-composer-draft-reader'
import type { HeadlessScreens } from './headless-screens-contract'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import type { TerminalOutput } from './terminal-output-contract'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'

/** The rows around the cursor, also of a screen only the provider holds, as after an app restart;
 *  null while it can't be read up to the latest output. */
export async function readCurrentCursor(
  { screens, output }: { screens: HeadlessScreens; output: TerminalOutput },
  ptyId: string
): Promise<TerminalCursorContext | null> {
  if (!screens.prefersProviderSnapshot(ptyId)) {
    return screens.readCaughtUpCursor(ptyId)
  }
  const wait = { timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS }
  const snapshot = await screens.providerBuffers.serialize(ptyId, {}, wait)
  const emulation = await loadHeadlessEmulator().catch(() => null)
  if (!snapshot || !emulation || snapshot.seq < output.getPtyOutputSequence(ptyId)) {
    return null
  }
  const { cols, rows, data } = snapshot
  const emulator = new emulation.HeadlessEmulator({ cols, rows, scrollback: 0 })
  try {
    await emulator.write(data)
    return emulator.getCursorLineContext()
  } finally {
    emulator.dispose()
  }
}

/** All the user typed on the agent's input line, '' for none, null when it can't be read whole. */
export function readWholeAgentInputLine(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): string | null {
  if (isFramedTerminalComposerEmpty(context)) {
    return ''
  }
  const painted = detectTerminalComposerDraft(context)?.text
  const typed = readTerminalComposerTypedText(context)
  // A box scrolled out of view reads as painted text, but not as typed text.
  if (painted !== undefined && typed === null) {
    return null
  }
  const line = readRecognizedAgentComposerDraftFromContext(context, agent, agent === 'antigravity')
  // The painted text drops the indentation of its lines.
  return line === painted ? typed : line
}

export async function projectAnsiSnapshot(
  snapshot: Pick<PtyProviderBufferSnapshot, 'cols' | 'rows' | 'data' | 'scrollbackAnsi'>,
  tailLimit?: number
): Promise<RuntimeTerminalProjection | null> {
  const data =
    tailLimit === undefined ? snapshot.data : (snapshot.scrollbackAnsi ?? '') + snapshot.data
  if (!data) {
    return { lines: [] }
  }
  const emulation = await loadHeadlessEmulator().catch(() => null)
  if (!emulation) {
    return null
  }
  const emulator = new emulation.HeadlessEmulator({
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollback: tailLimit ?? 0
  })
  try {
    if (tailLimit === undefined) {
      await emulator.write(`\x1b[2J\x1b[3J\x1b[H${data}`)
      return projectTerminalVisibleLines(emulator)
    }
    await emulator.write(data)
    return projectTerminalTailLines(emulator, tailLimit)
  } finally {
    emulator.dispose()
  }
}
