import type { RuntimeTerminalProjection } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { loadHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'

export async function projectAnsiSnapshot(
  snapshot: Pick<PtyProviderBufferSnapshot, 'cols' | 'rows' | 'data' | 'scrollbackAnsi'>,
  tailLimit?: number,
  attributes = false
): Promise<RuntimeTerminalProjection | null> {
  const data =
    tailLimit === undefined ? snapshot.data : (snapshot.scrollbackAnsi ?? '') + snapshot.data
  if (!data && !attributes) {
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
      return projectTerminalVisibleLines(emulator, { attributes })
    }
    await emulator.write(data)
    return projectTerminalTailLines(emulator, tailLimit)
  } finally {
    emulator.dispose()
  }
}
