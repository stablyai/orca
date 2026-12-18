// Pure record-sanitization, fence-advancing, and history-origin helpers for bot chat migration.

import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  isPersistedAgentSessionRecord,
  type AgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type {
  JournalBotMigrationImportInput,
  JournalBotMigrationRow
} from './journal-bot-migration-export'

export type PendingMoveNotice = {
  sessionId: string
  epoch: string
  itemId: string
  sequence: number
  ownerFence: number
  text: string
}

export function resolveMigratedWorkspaceId(
  rawWorkspaceId: string,
  sourceHomeId: string,
  destHomeId: string,
  workspaceIdMap: Readonly<Record<string, string>>
): { workspaceId: string; isHome: boolean } {
  const srcKey = sourceHomeId ? folderWorkspaceKey(sourceHomeId) : ''
  const destKey = destHomeId ? folderWorkspaceKey(destHomeId) : ''
  if (rawWorkspaceId === sourceHomeId || (srcKey && rawWorkspaceId === srcKey)) {
    return { workspaceId: destKey, isHome: true }
  }
  const mapped = workspaceIdMap[rawWorkspaceId]
  return mapped ? { workspaceId: mapped, isHome: false } : { workspaceId: destKey, isHome: true }
}

function resolveMigratedLocation(
  location: AgentSessionRecord['location'],
  sourceHomeId: string,
  destHomeId: string,
  workspaceIdMap: Readonly<Record<string, string>>,
  workspaceKindMap?: Readonly<Record<string, AgentSessionRecord['location']['workspaceKind']>>
): AgentSessionRecord['location'] {
  const { workspaceId, isHome } = resolveMigratedWorkspaceId(
    location.workspaceId,
    sourceHomeId,
    destHomeId,
    workspaceIdMap
  )
  return {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId,
    workspaceKind: isHome
      ? 'folder'
      : (workspaceKindMap?.[location.workspaceId] ?? location.workspaceKind)
  }
}

function resolveDestinationAccountHome(
  accountHome: AgentSessionAccountHome,
  destinationHomePath: string
): AgentSessionAccountHome {
  if ('kind' in accountHome) {
    return { kind: 'opencode', locator: { kind: 'unmanaged' } }
  }
  return {
    variable: accountHome.variable,
    path: destinationHomePath || accountHome.path
  }
}

function sessionHasConversationHistory(
  rows: readonly JournalBotMigrationRow[],
  epoch: string | null
): boolean {
  if (!epoch) {
    return false
  }
  return rows.some((row) => {
    if (row.epoch !== epoch || Number(row.hidden ?? 0) !== 0) {
      return false
    }
    if (typeof row.payload_json !== 'string') {
      return false
    }
    try {
      const parsed: unknown = JSON.parse(row.payload_json)
      if (typeof parsed !== 'object' || parsed === null) {
        return true
      }
      const bodyKind =
        'body' in parsed &&
        typeof parsed.body === 'object' &&
        parsed.body !== null &&
        'kind' in parsed.body
          ? parsed.body.kind
          : undefined
      const topKind = 'kind' in parsed ? parsed.kind : undefined
      return (bodyKind ?? topKind) !== 'status'
    } catch {
      return true
    }
  })
}

export function rewriteHistoryOrigin(
  raw: string | null,
  chatIdMap: Readonly<Record<string, string>>
): string | null {
  if (!raw) {
    return raw
  }
  try {
    const rawParsed: unknown = JSON.parse(raw)
    if (typeof rawParsed !== 'object' || rawParsed === null || Array.isArray(rawParsed)) {
      return raw
    }
    const parsed = Object.fromEntries(Object.entries(rawParsed))
    if (typeof parsed.sourceSessionId === 'string' && chatIdMap[parsed.sourceSessionId]) {
      parsed.sourceSessionId = chatIdMap[parsed.sourceSessionId]
    }
    if (typeof parsed.sessionId === 'string' && chatIdMap[parsed.sessionId]) {
      parsed.sessionId = chatIdMap[parsed.sessionId]
    }
    return JSON.stringify(parsed)
  } catch {
    return raw
  }
}

export function prepareMigratedSessionRecords(
  input: JournalBotMigrationImportInput,
  chatIdMap: Readonly<Record<string, string>>,
  chatStateBySourceSession: ReadonlyMap<string, JournalBotMigrationRow>,
  itemRowsBySourceSession: ReadonlyMap<string, JournalBotMigrationRow[]>
): {
  importedRecordJsons: { sessionId: string; json: string }[]
  pendingNotices: PendingMoveNotice[]
} {
  const importedRecordJsons: { sessionId: string; json: string }[] = []
  const pendingNotices: PendingMoveNotice[] = []

  for (const entry of input.bundle.records) {
    const rawParsed: unknown = JSON.parse(entry.recordJson)
    if (!isPersistedAgentSessionRecord(rawParsed)) {
      throw new Error(`Invalid persisted agent session record for "${entry.sessionId}".`)
    }
    const parsed = decodePersistedAgentSessionRecord(rawParsed).record
    const {
      launchedAccount: _la,
      acquiredAccount: _aa,
      instructionsKey: _ik,
      launchDirectory: _ld,
      ...cleanRecord
    } = parsed

    const targetSessionId = chatIdMap[entry.sessionId] ?? entry.sessionId
    const stateRow = chatStateBySourceSession.get(entry.sessionId)
    const activeEpoch = typeof stateRow?.epoch === 'string' ? stateRow.epoch : null
    const sessionItems = itemRowsBySourceSession.get(entry.sessionId) ?? []
    const highestStateFence = Number(stateRow?.highest_fence ?? 0)
    const baseFence = Math.max(cleanRecord.lease?.runtimeFence ?? 0, highestStateFence, 1)
    const hasHistory = sessionHasConversationHistory(sessionItems, activeEpoch)
    const nextFence = hasHistory ? baseFence + 1 : baseFence
    const dividerItemId = `computer-move:${input.moveId}:${targetSessionId}`

    const updatedRecord: AgentSessionRecord = {
      ...cleanRecord,
      sessionId: targetSessionId,
      location: resolveMigratedLocation(
        cleanRecord.location,
        input.sourceHomeFolderWorkspaceId,
        input.destinationHomeFolderWorkspaceId,
        input.workspaceIdMap,
        input.workspaceKindMap
      ),
      accountHome: resolveDestinationAccountHome(
        cleanRecord.accountHome,
        input.destinationHomePath
      ),
      providerHandleChain: [],
      ...(cleanRecord.forkedFrom
        ? {
            forkedFrom: {
              ...cleanRecord.forkedFrom,
              sessionId:
                chatIdMap[cleanRecord.forkedFrom.sessionId] ?? cleanRecord.forkedFrom.sessionId
            }
          }
        : {}),
      ...(hasHistory
        ? {
            providerSwitchedAtFence: nextFence,
            providerHandoff: {
              fromProvider: cleanRecord.provider,
              toProvider: cleanRecord.provider,
              switchedAt: input.movedAt,
              dividerItemId,
              reason: 'computer-move',
              movedFromComputer: input.sourceComputerName,
              contextRequired: true
            }
          }
        : {
            providerHandoff: undefined,
            providerSwitchedAtFence: undefined
          }),
      lease: {
        sessionId: targetSessionId,
        runtimeKind: 'native',
        runtimeFence: nextFence,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: cleanRecord.lease?.claimKeyId || 'migrated',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      updatedAt: input.movedAt
    }

    importedRecordJsons.push({
      sessionId: targetSessionId,
      json: JSON.stringify(encodeAgentSessionRecord(updatedRecord))
    })

    if (hasHistory && activeEpoch && stateRow) {
      const epochItems = sessionItems.filter((item) => item.epoch === activeEpoch)
      const maxSeq = epochItems.reduce(
        (max, row) => Math.max(max, Number(row.sequence ?? 0)),
        Number(stateRow.last_sequence ?? 0)
      )
      const noticeSeq = maxSeq + 1
      const noticeItemId = agentJournalItemKey({
        provider: 'orca',
        clientMessageId: dividerItemId
      })
      stateRow.last_sequence = noticeSeq
      stateRow.highest_fence = nextFence
      pendingNotices.push({
        sessionId: targetSessionId,
        epoch: activeEpoch,
        itemId: noticeItemId,
        sequence: noticeSeq,
        ownerFence: baseFence,
        text: `History moved from ${input.sourceComputerName}; agent starts a new CLI session with a summary`
      })
    }
  }

  return { importedRecordJsons, pendingNotices }
}
