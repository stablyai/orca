import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { HeadlessScreensPart } from '../../../runtime/terminal/output/headless-screens-part'
import { rendererSerializerReadiness } from './serializer-state'
import { buildFreshShellViewportSequence } from '#shared/terminal/viewport/terminal-fresh-shell-viewport'

export function seedHeadlessTerminalFromSpawnResult(
  screens: Pick<HeadlessScreensPart, 'seedHeadlessTerminal' | 'headlessRetention'> | undefined,
  result: PtySpawnResult
): void {
  if (!screens) {
    return
  }
  screens.headlessRetention.attachScreens.delete(result.id)
  if (result.isReattach === true && rendererSerializerReadiness.has(result.id)) {
    return
  }
  if (typeof result.snapshot === 'string' && result.snapshot.length > 0) {
    const size =
      typeof result.snapshotCols === 'number' && typeof result.snapshotRows === 'number'
        ? { cols: result.snapshotCols, rows: result.snapshotRows }
        : undefined
    screens.seedHeadlessTerminal(result.id, result.snapshot, size, {
      ...(typeof result.snapshotKittyKeyboardFlags === 'number'
        ? { kittyKeyboardFlags: result.snapshotKittyKeyboardFlags }
        : {}),
      providerSeq: result.providerSequence?.snapshotValue ?? result.providerSequence?.value,
      ...(result.snapshotTerminalOwner ? { terminalOwner: result.snapshotTerminalOwner } : {})
    })
  } else if (
    // Seed even when the renderer owns history: its xterm holds only this same payload, and a pane
    // revealed after output arrived while hidden repaints from the host copy (STA-14063).
    result.coldRestore &&
    typeof result.coldRestore.scrollback === 'string' &&
    result.coldRestore.scrollback.length > 0
  ) {
    const size =
      typeof result.coldRestore.cols === 'number' && typeof result.coldRestore.rows === 'number'
        ? { cols: result.coldRestore.cols, rows: result.coldRestore.rows }
        : undefined
    // A fresh shell follows the restored history: park the cursor below it, as the window does,
    // or a view painted from this copy (a paired host's desktop, a phone) joins the new prompt.
    // Cold restores come only from this host's daemon, so its platform names the PTY backend.
    const position =
      result.coldRestore.shellPositionAnsi ??
      buildFreshShellViewportSequence(size?.rows ?? 24, process.platform === 'win32')
    const seed = result.coldRestore.scrollback + position
    screens.seedHeadlessTerminal(result.id, seed, size, {
      cwd: result.coldRestore.cwd,
      oscLinks: result.coldRestore.oscLinks,
      preferProviderIfExisting: true
    })
  } else if (typeof result.replay === 'string' && result.replay.length > 0) {
    screens.seedHeadlessTerminal(result.id, result.replay)
  }
}
