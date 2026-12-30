import type { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { HeadlessEmulatorExtraSuspendState } from '../emulation/headless-emulator-suspend-state'
import type { Model } from './bridge'
import { snapshot } from './snapshot'

export function readRegisters(
  z: Model,
  keys: TerminalKittyKeyboardModeTracker,
  preceding?: number
): HeadlessEmulatorExtraSuspendState {
  const [x, y, , cols, , pending, , , , , , , , bits, depth, , printed, absolute, savedX, origin] =
    z.stats()
  const flags = keys.flags
  const mainFlags = Reflect.get(keys, 'mainFlags')
  const altFlags = Reflect.get(keys, 'altFlags')
  const mainStack = Reflect.get(keys, 'mainStack')
  const altStack = Reflect.get(keys, 'altStack')
  if (
    !Number.isSafeInteger(mainFlags) ||
    !Number.isSafeInteger(altFlags) ||
    !Array.isArray(mainStack) ||
    !Array.isArray(altStack)
  ) {
    throw new Error('unavailable keyboard state')
  }
  const mode = z.keyboard
  return {
    kitty: {
      flags,
      mainFlags,
      altFlags,
      mainStack: mainStack.map((v: { flags: number }) => v.flags),
      altStack: altStack.map((v: { flags: number }) => v.flags)
    },
    precedingJoinState: preceding ?? (printed ? 2 : 0),
    activeCursor: { x: pending ? cols : x, y },
    normalSavedCursor: {
      x: savedX,
      y: absolute - depth,
      originMode: !!origin,
      wraparoundMode: !(bits & 131072)
    },
    ...(mode ? { modifyOtherKeys: { armed: true, level: mode & 65535 } } : {}),
    ...(z.oscText.scanTail ? { oscScanTail: z.oscText.scanTail } : {})
  }
}

// Apply parser tails after the screen and restore the registers used by the next write.
export function populateTerminal(
  z: Model,
  emulator: HeadlessEmulator,
  keys: TerminalKittyKeyboardModeTracker,
  preceding?: number
) {
  const shot = snapshot(z, false)
  const transfer =
    shot.scrollbackAnsi +
    shot.rehydrateSequences +
    shot.snapshotAnsi +
    (z.sync ? '\x1b[?2026h' : '') +
    z.partialEscapeTail
  if (!emulator.writeSync(transfer)) {
    throw new Error('restore')
  }
  emulator.setCwd(shot.cwd)
  if (shot.lastTitle !== undefined) {
    emulator.setLastTitle(shot.lastTitle)
  }
  emulator.restoreExtraSuspendState(readRegisters(z, keys, preceding))
  // ANSI cannot encode whether the first retained row continued an evicted line.
  if (z.top || z.primaryTop) {
    const views = Reflect.get(emulator, 'terminal')?._core?.buffers
    for (const view of new Set([
      ...(z.top ? [views?.active] : []),
      ...(z.primaryTop ? [views?.normal] : [])
    ])) {
      if (typeof view?.setWrapped !== 'function' || !view.lines?.get(0)) {
        throw new Error('wrapped row unavailable')
      }
      view.setWrapped(0, true)
    }
  }
}
