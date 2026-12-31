import { expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { newPtyRecord } from '../../terminal/lifecycle/new-pty-record'
import { PairedRendererTerminals } from './paired-renderer-terminals'

// Dropping one hides a running terminal from every paired client.
it('restores every live terminal of a workspace that has no tab list', () => {
  const paneKeys = new Map([
    ['pty-1', 'tab-1:11111111-1111-4111-8111-111111111111'],
    ['pty-2', 'tab-2:22222222-2222-4222-8222-222222222222']
  ])
  const snapshots = new Map<string, RuntimeMobileSessionTabsSnapshot>()
  const published: string[] = []
  const terminals = new PairedRendererTerminals({
    getPty: (ptyId) => ({
      ...newPtyRecord({ ptyId, worktreeId: 'wt-a', connectionId: null, wslDistro: null }, {}, null),
      connected: true
    }),
    paneOfPty: ({ ptyId }) => {
      const paneKey = paneKeys.get(ptyId) ?? null
      return { tabId: paneKey?.split(':')[0] ?? null, paneKey, recordedAtGraphSequence: 0 }
    },
    getSnapshot: (worktreeId) => snapshots.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => void snapshots.set(worktreeId, snapshot),
    publishTerminal: (_worktreeId, pty) => void published.push(pty.ptyId)
  })
  for (const ptyId of paneKeys.keys()) {
    terminals.setOwned(ptyId, true)
  }

  terminals.restoreLive(null, { missingSnapshotOnly: true, notify: false })

  expect(published).toEqual(['pty-1', 'pty-2'])
})
