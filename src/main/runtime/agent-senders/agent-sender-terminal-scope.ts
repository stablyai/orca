import type { AgentSenderAssociation } from '../../../shared/orchestration/mailbox/agent-sender-associations'
import type { AgentSenderPane } from './agent-sender-live-panes'
import type { AgentSenderPublisher, AgentSenderScope } from './runtime-agent-sender-publication'
import type { AgentSenderWorkers } from './runtime-agent-sender-worker-history'

/** Each pane's tab list, for the panes whose list is not where they run. */
export function agentSenderTabListsByPane(panes: Iterable<AgentSenderPane>): Map<string, string> {
  return new Map(
    [...panes].flatMap((pane) => (pane.tabList ? [[pane.paneKey, pane.tabList] as const] : []))
  )
}

/** Withdraws published worker rows a failed refresh can no longer prove. */
export function withdrawPublishedDispatchActors(
  publisher: Pick<AgentSenderPublisher, 'current' | 'publish'>
): void {
  const current = publisher.current()
  if (current.associations.some((row) => row.dispatchActor === true)) {
    // Unread custody cannot prove any worker, including historical aliases; a relevant change retries.
    publisher.publish({
      ...current,
      associations: stripDispatchActorRows(current.associations),
      attachments: [...current.attachments]
    })
  }
}

/** Combines live original terminal handles with worker lineage rows and remote attachments. */
export function stripDispatchActorRows(
  associations: readonly AgentSenderAssociation[]
): AgentSenderAssociation[] {
  return associations.filter((row) => row.dispatchActor !== true)
}

export function buildTerminalSenderScope(
  panes: Map<string, AgentSenderPane & { original: boolean }>,
  read: AgentSenderWorkers
): Pick<AgentSenderScope, 'associations' | 'attachments'> {
  const rows = new Map<string, AgentSenderAssociation>()
  const add = (identity: string, paneKey: string, dispatchActor?: true) => {
    const pane = panes.get(paneKey)
    // A live handle names its own pane before any worker lineage that once used it.
    if (pane && !rows.has(identity)) {
      rows.set(identity, {
        identity,
        paneKey,
        worktreeId: pane.worktreeId,
        ...(dispatchActor ? { dispatchActor } : {})
      })
    }
  }
  for (const pane of panes.values()) {
    if (pane.original) {
      add(pane.handle, pane.paneKey)
    }
  }
  for (const worker of read.workers) {
    add(worker.identity, worker.paneKey, worker.dispatchActor)
  }
  return {
    associations: [...rows.values()],
    attachments: read.remote.flatMap((worker) => {
      const pane = panes.get(worker.paneKey)
      return pane
        ? [
            {
              identity: worker.identity,
              paneKey: worker.paneKey,
              worktreeId: pane.worktreeId,
              homePeerFingerprint: worker.homePeerFingerprint
            }
          ]
        : []
    })
  }
}

// Primitives compared in place: a status-only build allocates no key string.
export function buildTerminalSenderKey(
  history: string | undefined,
  principals: string | undefined,
  pairing: number,
  peerFingerprint: string | undefined,
  panes: Map<string, AgentSenderPane & { original: boolean }>
): unknown[] {
  const key: unknown[] = [history, principals, pairing, peerFingerprint]
  for (const p of panes.values()) {
    key.push(
      p.paneKey,
      p.worktreeId,
      p.handle,
      p.processIncarnation,
      p.hostScope,
      p.launchTokenHash,
      p.original
    )
  }
  return key
}

// A store says when what chats read changed; a reader without it is listed.
export function buildChatSenderKey(
  listRecords: unknown,
  chatIdentityRevision: number | null | undefined,
  records: {
    listRecords(): { sessionId: string; location: unknown; conversationCommand?: unknown }[]
    getVisibleSessionTabIndex?: () => unknown
  } | null
): unknown[] {
  return [
    listRecords,
    chatIdentityRevision !== undefined && chatIdentityRevision !== null
      ? chatIdentityRevision
      : records === null
        ? undefined
        : JSON.stringify([
            records.listRecords().map((r) => [r.sessionId, r.location, r.conversationCommand]),
            records.getVisibleSessionTabIndex?.()
          ])
  ]
}
