import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import {
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from '../persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

it('persists the first completion cutoff across two more startups with legacy read evidence intact', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-completion-upgrade-'))
  const prior = getDefaultPersistedState(testState.dir)
  const key = chatPaneKey('existing-chat')
  const marks = {
    [key]: 300,
    ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`t-${i}:p`, 400 + i]))
  }
  writeDataFile({
    ...prior,
    ui: {
      ...prior.ui,
      acknowledgedAgentsByPaneKey: marks,
      manuallyUnreadTurnsByPaneKey: { [key]: 310 }
    }
  })
  try {
    const first = createStore()
    const cutoff = first.getUI().chatCompletionBaselineAt
    expect(cutoff).toBeGreaterThan(900)
    await first.flushAsync()
    await first.freezeWritesAsync()
    for (let startup = 0; startup < 2; startup++) {
      const store = createStore()
      expect(store.getUI().chatCompletionBaselineAt).toBe(cutoff)
      expect(store.getUI().acknowledgedAgentsByPaneKey).toEqual(marks)
      expect(store.getUI().manuallyUnreadTurnsByPaneKey).toEqual({ [key]: 310 })
      await store.flushAsync()
      await store.freezeWritesAsync()
    }
    expect(readPersistedState().ui.chatCompletionBaselineAt).toBe(cutoff)
  } finally {
    rmSync(testState.dir, { recursive: true, force: true })
  }
})
