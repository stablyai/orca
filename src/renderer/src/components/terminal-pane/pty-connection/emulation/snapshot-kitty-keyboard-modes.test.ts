import { expect, it } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindSnapshotKittyKeyboardModes } from './snapshot-kitty-keyboard-modes'

function createSession() {
  const orderedSeqs: (number | undefined)[] = []
  const session = {
    kittyKeyboardModes: new TerminalKittyKeyboardModeTracker(),
    recordRendererOrderedSeq: (snapshot: { seq?: number }) => orderedSeqs.push(snapshot.seq)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binder only touches these two session members.
  bindSnapshotKittyKeyboardModes(session as unknown as ConnectPanePtySession)
  return { session: session as unknown as ConnectPanePtySession, orderedSeqs }
}

// Reattach/restart Kitty restore: flags are adopted only with a proven snapshotSeq boundary.
it('adopts snapshot Kitty flags only when the reattach snapshotSeq is proven', () => {
  const proven = createSession()
  proven.session.applySnapshotKittyKeyboardModes('screen', {
    kittyKeyboardFlags: 1,
    snapshotSeq: 35
  })
  expect(proven.session.kittyKeyboardModes.snapshotFlags).toBe(1)
  expect(proven.session.kittyKeyboardModes.flags).toBe(1)
  expect(proven.orderedSeqs).toEqual([35])

  // A dropped boundary leaves a fresh renderer's flags unknown instead of claiming them.
  const unproven = createSession()
  unproven.session.applySnapshotKittyKeyboardModes('screen', { kittyKeyboardFlags: 1 })
  expect(unproven.session.kittyKeyboardModes.snapshotFlags).toBeUndefined()
  expect(unproven.session.kittyKeyboardModes.flags).toBe(0)
  expect(unproven.orderedSeqs).toEqual([])
})
