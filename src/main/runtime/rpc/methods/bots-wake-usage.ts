import type {
  BotWakeUsageReport,
  BotWakeUsageRow
} from '../../../../shared/agent-usage/analytics/bot-wake-usage'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readSessionParties } from '../../orchestration/addressing/session-party-reader'
import {
  isRecordedStructuredWorkerSession,
  resolveStructuredWorkerIdentityForRoot
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { BotWakeUsageRange } from '../../../../shared/rpc-contract/bot-wake-usage-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { mergeBotWakeUsageRow } from '../../../native-chat/agent-session-journal/journal-bot-wake-usage'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { defineMethod, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'

type BotWakeUsageAccumulator = Omit<BotWakeUsageReport['bots'][number], 'rows'> & {
  rows: Map<string, BotWakeUsageRow>
}

export const BOTS_WAKE_USAGE_METHOD = defineMethod({
  name: 'bots.wakeUsage',
  ...notShared('workspace'),
  params: BotWakeUsageRange,
  handler: async ({ days }, context): Promise<BotWakeUsageReport> => {
    ownerOnly(context, 'Bot wake usage is available in the owner’s Stats & Usage.')
    const { runtime, signal } = context
    const bots = runtime.bots.list()
    if (!bots.length) {
      return { bots: [] }
    }
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.ensureStructuredAgentSessionHost()
    )
    const host = getStructuredAgentSessionHost()
    const store = readAgentSessionRecordStore()
    if (!host || !store) {
      throw new Error('The agent session journal is unavailable on this host.')
    }
    const end = new Date()
    end.setHours(0, 0, 0, 0)
    end.setDate(end.getDate() + 1)
    const start = new Date(end)
    start.setDate(start.getDate() - days)
    const byWorkspace = new Map<string, BotWakeUsageAccumulator>(
      bots.map((bot) => [
        folderWorkspaceKey(bot.folderWorkspaceId),
        {
          id: bot.id,
          name: bot.name,
          rows: new Map(),
          unmeasuredTurns: 0,
          unavailableChats: 0
        }
      ])
    )
    const records = (
      store.listRecordsInWorkspace
        ? [...byWorkspace.keys()].flatMap(store.listRecordsInWorkspace)
        : store.listRecords()
    ).flatMap((record) => {
      const bot = byWorkspace.get(record.location.workspaceId)
      const boundary = record.forkedFrom?.childBoundary
      return bot && !record.neverStarted && isOrcaSessionId(record.sessionId)
        ? [
            {
              id: record.sessionId,
              root: canonicalOrcaSessionId(record.sessionId, store),
              bot,
              inheritedThrough: boundary?.kind === 'item' ? boundary.itemId : undefined
            }
          ]
        : []
    })
    const parties = readSessionParties(runtime.getOrchestrationDb(), [
      ...new Set(records.map(({ root }) => root))
    ])
    for (const { id, root, bot, inheritedThrough } of records) {
      if (
        resolveStructuredWorkerIdentityForRoot(root, parties) ||
        isRecordedStructuredWorkerSession(root, parties)
      ) {
        continue
      }
      const report = await journalSqlReads(host.deps.journalDatabase.readers, id).botWakeUsage(
        {
          from: start.getTime(),
          until: end.getTime(),
          lookAround: runtime.lookAround.botOfLook(id) === bot.id,
          inheritedThrough
        },
        { signal }
      )
      if (!report) {
        bot.unavailableChats++
        continue
      }
      bot.unmeasuredTurns += report.unmeasuredTurns
      for (const row of report.rows) {
        mergeBotWakeUsageRow(bot.rows, row)
      }
    }
    return {
      bots: [...byWorkspace.values()].map((bot) => ({ ...bot, rows: [...bot.rows.values()] }))
    }
  }
})
