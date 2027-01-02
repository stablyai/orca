import {
  compareWorkerDockEntries,
  type WorkerDockElsewhereEntry,
  type WorkerDockSnapshot
} from '#shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import type { SummaryIdentity } from '../../native-chat/tools/tasks/dock/worker-dock-summary'

type BotGroupWorkerDockIdentity = WorkerDockSnapshot['identities'][number] | WorkerDockRowView

export type BotGroupMemberWorkerData = {
  sessionId: string
  botName: string
  available: boolean
  hasWorkerDockOpen: boolean
  incomplete: boolean
  workerRows: ReadonlyMap<string, WorkerDockRowView>
  workerIdentities: WorkerDockSnapshot['identities']
  providerRows: readonly WorkerDockRowView[]
  providerCountIdentities: readonly SummaryIdentity[]
  elsewhere: readonly WorkerDockElsewhereEntry[]
  loadWindow?: (anchor: string) => Promise<void>
}

type MergedBotGroupWorkerDock = {
  rows: Map<string, WorkerDockRowView>
  identities: BotGroupWorkerDockIdentity[]
  countIdentities: SummaryIdentity[]
  elsewhere: WorkerDockElsewhereEntry[]
  ownerByRowId: Map<string, BotGroupMemberWorkerData>
  hasWork: boolean
  incomplete: boolean
  unavailable: boolean
}

function tagRow(row: WorkerDockRowView, ownerLabel: string): WorkerDockRowView {
  return ownerLabel && row.ownerLabel !== ownerLabel ? { ...row, ownerLabel } : row
}

/** Merges worker dock feeds and provider background tasks across every local member session in a
 *  shared bot group room into one unified roster, keeping which member each row belongs to. */
export function mergeBotGroupWorkerMembers(
  members: readonly BotGroupMemberWorkerData[]
): MergedBotGroupWorkerDock {
  const rows = new Map<string, WorkerDockRowView>()
  const identities: BotGroupWorkerDockIdentity[] = []
  const countIdentities: SummaryIdentity[] = []
  const ownerByRowId = new Map<string, BotGroupMemberWorkerData>()
  const elsewhereBySource = new Map<string, WorkerDockElsewhereEntry>()
  let hasWorkerDockOpen = false
  let incomplete = false
  let unavailable = false

  for (const member of members) {
    if (member.hasWorkerDockOpen) {
      hasWorkerDockOpen = true
    }
    if (member.incomplete) {
      incomplete = true
    }
    if (!member.available) {
      unavailable = true
    }

    for (const [id, row] of member.workerRows) {
      rows.set(id, tagRow(row, member.botName))
      ownerByRowId.set(id, member)
    }
    for (const identity of member.workerIdentities) {
      identities.push(identity)
      countIdentities.push(identity)
      ownerByRowId.set(identity.id, member)
    }
    for (const row of member.providerRows) {
      const tagged = tagRow(row, member.botName)
      rows.set(tagged.id, tagged)
      identities.push(tagged)
      ownerByRowId.set(tagged.id, member)
    }
    for (const countIdentity of member.providerCountIdentities) {
      countIdentities.push(countIdentity)
    }
    for (const entry of member.elsewhere) {
      const existing = elsewhereBySource.get(entry.source)
      if (!existing || entry.running > existing.running) {
        elsewhereBySource.set(entry.source, {
          ...existing,
          ...entry,
          workspaceId: entry.workspaceId ?? existing?.workspaceId,
          title: entry.title ?? existing?.title
        })
      }
    }
  }

  identities.sort(compareWorkerDockEntries)
  const elsewhere = [...elsewhereBySource.values()]
  const hasWork =
    hasWorkerDockOpen || identities.length > 0 || elsewhere.length > 0 || incomplete || unavailable

  return {
    rows,
    identities,
    countIdentities,
    elsewhere,
    ownerByRowId,
    hasWork,
    incomplete,
    unavailable
  }
}
