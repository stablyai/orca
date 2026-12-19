import { expect, it } from 'vitest'
import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { buildVaultRows } from './ai-vault-virtual-rows'
import { retainVaultSelection, selectableVaultSessions } from './ai-vault-bulk-selection'

it('never carries a selection onto a hidden, newly blocked or retargeted delete', () => {
  const rows = ['visible', 'folded', 'filtered', 'busy', 'repaired', 'chat', 'moved'].map(
    aiVaultSessionAt
  )
  const selected = new Map(rows.map((row) => [row.id, row]))
  const [visible, folded, , busy, repaired, chat, moved] = rows
  const visibleRows = buildVaultRows(
    [
      { key: 'closed', label: 'Closed', sessions: [folded] },
      {
        key: 'results',
        label: null,
        sessions: [
          { ...visible, title: 'Updated' },
          busy,
          { ...repaired, hostPairingRevision: 2 },
          { ...chat, structuredSession: { workspaceId: 'ws', sessionId: 'other' } },
          { ...moved, filePath: '/other' },
          aiVaultSessionAt('new')
        ]
      }
    ],
    new Set(['closed'])
  )
  const candidates = selectableVaultSessions(visibleRows, (session) => session !== busy)
  expect([...candidates.keys()]).toEqual(['visible', 'repaired', 'chat', 'moved', 'new'])
  expect([...retainVaultSelection(selected, candidates).keys()]).toEqual(['visible'])
})
