import { expect, it } from 'vitest'
import { RestoredAgentDialogs } from './restored-agent-dialogs'
import { claudeBackgroundShellsOnScreen } from './claude-model-wait-screen'

function dialogsShowing(screen: { lines: readonly string[] | null }) {
  return new RestoredAgentDialogs(
    { prefersProvider: () => false, readWaitScreen: async () => null },
    { read: () => null },
    { currentProviderFrame: () => null, captureProviderFrame: async () => null },
    { read: () => (screen.lines ? { lines: screen.lines } : null) }
  )
}

const restingWithShells = [
  '\u273B Baked for 4m 2s \u00B7 done 1:31 AM \u00B7 1 shell still running',
  '\u276F ',
  '\u23F5\u23F5 bypass permissions on \u00B7 2 shells \u00B7 \u2190 1 agent \u00B7 \u2193 to manage'
]

it('reads Claude listing background shells in its footer or turn-end line', () => {
  expect(claudeBackgroundShellsOnScreen(restingWithShells.slice(2))).toBe(true)
  expect(claudeBackgroundShellsOnScreen(restingWithShells.slice(0, 1))).toBe(true)
  expect(claudeBackgroundShellsOnScreen(['\u276F ', '\u23F5\u23F5 bypass permissions on'])).toBe(
    false
  )
})

it('keeps a restored shell hold while the screen lists shells, and spends it once a screen does not', () => {
  const screen: { lines: readonly string[] | null } = { lines: null }
  const dialogs = dialogsShowing(screen)
  // A screen not yet painted after reattach proves nothing.
  expect(dialogs.mayHoldBackgroundShells('pty-1')).toBe(true)
  screen.lines = restingWithShells
  expect(dialogs.mayHoldBackgroundShells('pty-1')).toBe(true)
  screen.lines = ['\u276F ', '\u23F5\u23F5 bypass permissions on']
  expect(dialogs.mayHoldBackgroundShells('pty-1')).toBe(false)
  // Once ruled out it stays out, even if shells appear again under a later turn.
  screen.lines = restingWithShells
  expect(dialogs.mayHoldBackgroundShells('pty-1')).toBe(false)
  dialogs.forget('pty-1')
  expect(dialogs.mayHoldBackgroundShells('pty-1')).toBe(true)
})
