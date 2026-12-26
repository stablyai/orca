import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import {
  paneRowNamesSessionSince,
  type AgentSessionResumeHold,
  type ResumedAgentSession
} from './agent-session-resume-claims'

export type ProviderSessionHoldersHost = {
  getRowsForSession(
    agent: string,
    session: ResumedAgentSession['providerSession']
  ): AgentStatusIpcPayload[]
  capturePaneOf(): (pty: RuntimePtyWorktreeRecord) => PtyPane
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  /** Whether a pane whose terminals are these may still run its agent. */
  paneHoldsSession(paneKey: string, panePtyIds: string[]): boolean
  /** Null on a host that cannot ask whether a pane's agent still runs. */
  getAgentPresenceCheck(): ((paneKey: string, exitedSince: number) => Promise<string | null>) | null
}

/** The hook store names the held session in its pane, from a row since the claim. */
export function rowsReportResumeHold(
  rows: readonly AgentStatusIpcPayload[],
  hold: AgentSessionResumeHold
): boolean {
  // Why since the claim: the pane's earlier agent may have named the same session.
  return rows.some(
    (row) =>
      isEquivalentPaneKey(row.paneKey, hold.paneKey) &&
      agentProviderSessionsEqual(hold.agent, row.providerSession, hold.providerSession) &&
      (row.evidenceObservedAt ?? row.receivedAt) >= hold.claimedAt
  )
}

/** Which other panes may still be writing a conversation, so nothing starts a second writer. */
export class ProviderSessionHolders {
  constructor(private readonly host: ProviderSessionHoldersHost) {}

  private readonly paneIdsByListing = new WeakMap<object, Map<string, string[]>>()

  /** The host's hook store places this conversation in a pane other than `ownPaneKey`, not proven exited. */
  async isLiveInAnotherPane(
    session: ResumedAgentSession,
    ownPaneKey: string | null,
    legacyOwnPaneKey?: string | null,
    listing?: object
  ): Promise<boolean> {
    const holderPaneKeys = this.holderPaneKeys(session, ownPaneKey, legacyOwnPaneKey, listing)
    if (holderPaneKeys.length === 0) {
      return false
    }
    // Agents can exit while shells live; proven hook exit releases the hold.
    const checkPresence = this.host.getAgentPresenceCheck()
    const verdicts = await Promise.all(
      holderPaneKeys.map((paneKey) =>
        checkPresence ? checkPresence(paneKey, 0).catch(() => null) : Promise.resolve(null)
      )
    )
    return verdicts.some((verdict) => verdict !== 'exited')
  }

  /** True once another pane newly holds this conversation or renews its row for it, read synchronously. */
  watch(session: ResumedAgentSession | null, ownPaneKey: string | null): () => boolean {
    const startedAt = Date.now()
    const holders = () => (session ? this.holderPaneKeys(session, ownPaneKey) : [])
    const before = new Set(holders())
    const hooks = {
      getAgentRowsForProviderSession: (agent: string, s: ResumedAgentSession['providerSession']) =>
        this.host.getRowsForSession(agent, s)
    }
    const renewed = (key: string) =>
      session !== null && paneRowNamesSessionSince(hooks, session, key, startedAt)
    return () => holders().some((key) => !before.has(key) || renewed(key))
  }

  /** Panes other than `ownPaneKey` whose hook rows hold this conversation, sampled synchronously. */
  private holderPaneKeys(
    session: ResumedAgentSession,
    ownPaneKey: string | null,
    legacyOwnPaneKey?: string | null,
    listing?: object
  ): string[] {
    const otherPaneKeys = new Set(
      this.host
        .getRowsForSession(session.agent, session.providerSession)
        .filter(
          (row) =>
            !row.paneSleep &&
            (!ownPaneKey || !isEquivalentPaneKey(row.paneKey, ownPaneKey)) &&
            (!legacyOwnPaneKey || !isEquivalentPaneKey(row.paneKey, legacyOwnPaneKey)) &&
            agentProviderSessionsEqual(session.agent, row.providerSession, session.providerSession)
        )
        .map((row) => row.paneKey)
    )
    if (otherPaneKeys.size === 0) {
      return []
    }
    // Only a listing shares this snapshot. The restart always checks current bindings.
    let panePtyIdsByPaneKey = listing && this.paneIdsByListing.get(listing)
    if (!panePtyIdsByPaneKey) {
      const paneOfPty = this.host.capturePaneOf()
      panePtyIdsByPaneKey = new Map<string, string[]>()
      for (const pty of this.host.getPtys().values()) {
        const key = paneOfPty(pty).paneKey
        if (key !== null && (listing || otherPaneKeys.has(key))) {
          const ids = panePtyIdsByPaneKey.get(key) ?? []
          ids.push(pty.ptyId)
          panePtyIdsByPaneKey.set(key, ids)
        }
      }
      if (listing) {
        this.paneIdsByListing.set(listing, panePtyIdsByPaneKey)
      }
    }
    // Only proven exit releases holders; dropped relays or unhydrated PTYs may still write the transcript.
    return [...otherPaneKeys].filter((paneKey) =>
      this.host.paneHoldsSession(paneKey, panePtyIdsByPaneKey.get(paneKey) ?? [])
    )
  }
}
