import { describe, expect, it } from 'vitest'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import {
  mergeBotGroupWorkerMembers,
  type BotGroupMemberWorkerData
} from './bot-group-worker-dock-merge'

function makeWorkerRow(id: string, dispatchId: string, title: string): WorkerDockRowView {
  return {
    kind: 'worker',
    id,
    dispatchId,
    source: 'session-1',
    name: title,
    title,
    model: 'claude-sonnet',
    state: 'running',
    changedAt: 1_000,
    startedAt: 1_000,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }
}

function makeMember(overrides: Partial<BotGroupMemberWorkerData>): BotGroupMemberWorkerData {
  return {
    sessionId: 'bot-group-member-1',
    botName: 'Linden',
    party: 'orca_session_id:bot-group-member-1',
    available: true,
    hasWorkerDockOpen: false,
    incomplete: false,
    offersStopAll: false,
    workerRows: new Map(),
    workerIdentities: [],
    providerRows: [],
    providerCountIdentities: [],
    elsewhere: [],
    readLosses: () => 0,
    ...overrides
  }
}

describe('mergeBotGroupWorkerMembers', () => {
  // Guards multi-bot group worker aggregation (#82749): rows from distinct member sessions must
  // retain per-bot ownership for Stop/Clear routing and deduplicate shared elsewhere chats.
  it('merges running workers across members with bot attribution and deduplicates elsewhere entries', () => {
    const lindenRow = makeWorkerRow('w-linden', 'ctx_linden', 'Run backend suite')
    const kestrelRow = makeWorkerRow('w-kestrel', 'ctx_kestrel', 'Audit CSS tokens')
    const linden = makeMember({
      sessionId: 'bot-group-member-linden',
      botName: 'Linden',
      party: 'orca_session_id:bot-group-member-linden',
      hasWorkerDockOpen: true,
      workerRows: new Map([[lindenRow.id, lindenRow]]),
      workerIdentities: [
        {
          id: lindenRow.id,
          dispatchId: lindenRow.dispatchId,
          state: 'running',
          changedAt: 1_000,
          ownerActionsAvailable: true,
          settlement: null,
          hasModel: true
        }
      ],
      elsewhere: [{ source: 'chat-shared', sessionId: 'chat-shared', running: 1 }]
    })
    const kestrel = makeMember({
      sessionId: 'bot-group-member-kestrel',
      botName: 'Kestrel',
      party: 'orca_session_id:bot-group-member-kestrel',
      hasWorkerDockOpen: true,
      workerRows: new Map([[kestrelRow.id, kestrelRow]]),
      workerIdentities: [
        {
          id: kestrelRow.id,
          dispatchId: kestrelRow.dispatchId,
          state: 'running',
          changedAt: 2_000,
          ownerActionsAvailable: true,
          settlement: null,
          hasModel: true
        }
      ],
      elsewhere: [
        {
          source: 'chat-shared',
          sessionId: 'chat-shared',
          workspaceId: 'ws-1',
          title: 'Release prep',
          running: 2
        }
      ]
    })

    const merged = mergeBotGroupWorkerMembers([linden, kestrel])

    expect(merged.hasWork).toBe(true)
    expect(merged.identities.map((row) => row.id)).toEqual(['w-kestrel', 'w-linden'])
    expect(merged.rows.get('w-linden')?.ownerLabel).toBe('Linden')
    expect(merged.rows.get('w-kestrel')?.ownerLabel).toBe('Kestrel')
    expect(merged.ownerByRowId.get('w-linden')?.party).toBe(
      'orca_session_id:bot-group-member-linden'
    )
    expect(merged.ownerByRowId.get('w-kestrel')?.party).toBe(
      'orca_session_id:bot-group-member-kestrel'
    )
    expect(merged.elsewhere).toEqual([
      {
        source: 'chat-shared',
        sessionId: 'chat-shared',
        workspaceId: 'ws-1',
        title: 'Release prep',
        running: 2
      }
    ])
  })

  it('reports hasWork false when every member is idle and available', () => {
    const merged = mergeBotGroupWorkerMembers([
      makeMember({ sessionId: 'bot-group-member-1', botName: 'Linden' }),
      makeMember({ sessionId: 'bot-group-member-2', botName: 'Kestrel' })
    ])

    expect(merged.hasWork).toBe(false)
    expect(merged.identities).toEqual([])
    expect(merged.elsewhere).toEqual([])
  })
})
