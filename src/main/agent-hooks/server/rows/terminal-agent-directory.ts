import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  isReverseLookupUnavailable,
  type ReverseLookupUnavailable
} from '../../identity/agent-identity-worker-protocol'
import { type AgentProviderKey, sameProviderKey } from '../../identity/agent-provider-key'
import {
  agentProviderKeyOf,
  agentSightingOf,
  type PaneAgentIdentities,
  type ProviderSessionSighting
} from '../../identity/pane-agent-identities'
import { sleepingRecordOfKey, sleepingRecordOfPane } from '../../identity/sleeping-agent-records'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { CanonicalStatusRows } from './canonical-status-rows'
import type { HookStatusRows } from './hook-status-rows'
import type { RuntimeObservedPanes } from './runtime-observed-panes'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import { structuredStatusLegacyEvent } from './structured-status-event'

export type SleepingAgentSighting = Pick<
  SleepingAgentSessionRecord,
  'agent' | 'providerSession' | 'connectionId'
>

/** One terminal agent conversation's own transcript, as the payload naming it reported it. */
export type TerminalAgentTranscriptSource = {
  key: AgentProviderKey
  providerSession: AgentProviderSessionMetadata
  /** The identity store generation that vouched for `key`. */
  authority: number
}

/** Finds terminal agents by their Orca id: where one runs, its transcript, and a pane's own id. */
export class TerminalAgentDirectory {
  constructor(
    private readonly parts: {
      agents: PaneAgentIdentities
      rows: Pick<HookStatusRows, 'get'>
      canonicalStatus: CanonicalStatusRows
      tmuxStatus: Pick<TmuxPaneStatus, 'selectedStatus'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      observedPanes: Pick<RuntimeObservedPanes, 'has'>
    }
  ) {}

  /** Panes proven to run terminal agent `id` now; null when this host never minted it. A miss
   *  in the live index awaits the store, since a dormant conversation keeps its id.
   *  `includeSleeping` adds finished sleeping panes, as `worktree.ps` lists; they run nothing. */
  async placesOf(
    id: string,
    { includeSleeping = false }: { includeSleeping?: boolean } = {}
  ): Promise<{ paneKey: string; worktreeId?: string }[] | null> {
    const authority = this.parts.agents.authority()
    const known = await this.parts.agents.isTerminalIdentity(id)
    // An owner that ended during the wait proves nothing, not even an empty terminal.
    if (known !== true || authority !== this.parts.agents.generation) {
      return null
    }
    // Read the index after the await, so the places are the rows now, not when asked.
    const places: { paneKey: string; worktreeId?: string }[] = []
    for (const place of this.parts.agents.placesOf(id)) {
      // Canonical rows are never hydrated; a legacy row counts only once this runtime observed it,
      // since a saved status (even Done) cannot prove its process survived Orca being closed.
      // A sleeping row needs no such proof: it claims only a finished agent in a placed pane.
      const subject = place.canonical
        ? this.parts.canonicalStatus.subjectsByPane.get(place.paneKey)?.get(place.key)
        : undefined
      const row = place.canonical
        ? subject && this.parts.canonicalStatus.store.getParent(subject)?.status
        : this.parts.rows.get(place.key)
      const observed = place.canonical || this.parts.observedPanes.has(place.key)
      const ended = row && 'agentPresence' in row && row.agentPresence?.ended === true
      // Resume seeds, exited agents and unconfirmed restored rows prove no running agent.
      if (
        row &&
        ('paneSleep' in row && row.paneSleep ? includeSleeping : observed && !ended) &&
        row.providerSessionOnly !== true &&
        row.restoredUnconfirmed !== true
      ) {
        places.push({
          paneKey: place.paneKey,
          ...(row.worktreeId ? { worktreeId: row.worktreeId } : {})
        })
      }
    }
    return places
  }

  /** Whether this host minted terminal agent `id`; undefined when the store cannot answer now. */
  async isTerminalId(id: string): Promise<boolean | undefined> {
    return this.parts.agents.isTerminalIdentity(id)
  }

  /** Orca ids this host linked to a provider's own session id; unavailable when this identity
   *  file can't answer that by index; undefined when the store cannot answer now. */
  async idsOfProviderSession(
    providerSessionId: string
  ): Promise<OrcaSessionId[] | ReverseLookupUnavailable | undefined> {
    return this.parts.agents.idsOfProviderSession(providerSessionId)
  }

  /** Where terminal agent `id`'s transcript is: a current row carrying the id, in any state (a read
   *  needs no running agent), else a sleeping record naming its provider key. The session id and
   *  path come from one payload, never from a pane, so a row attributed to the wrong pane still
   *  names its own conversation. null: nothing names it now; undefined: the store cannot answer.
   *  `known` is an earlier answer: an id is never relinked, so while its store still stands a
   *  recheck needs no second store question. */
  async transcriptSource(
    id: string,
    readSleeping: () => Readonly<Record<string, SleepingAgentSighting>>,
    known?: TerminalAgentTranscriptSource
  ): Promise<TerminalAgentTranscriptSource | ReverseLookupUnavailable | null | undefined> {
    const authority = this.parts.agents.authority()
    const live = this.liveTranscriptSource(id, authority)
    if (live?.providerSession.transcriptPath) {
      return live
    }
    const linked =
      known?.authority === authority
        ? { key: known.key }
        : await this.parts.agents.providerKeyOf(id)
    if (authority !== this.parts.agents.generation) {
      return undefined
    }
    if (!linked) {
      return live ?? undefined
    }
    if (isReverseLookupUnavailable(linked)) {
      return live ?? linked
    }
    const { key } = linked
    const windows = process.platform === 'win32'
    // Sleeping records carry no distro to prove a WSL path's owner.
    if (!key || (windows && key.wslDistro !== '')) {
      return live
    }
    const records = readSleeping()
    if (live) {
      // Recovery records belong to panes; unrelated saved agents must not slow a live read.
      for (const place of this.parts.agents.placesOf(id)) {
        const record = sleepingRecordOfPane(records, place.paneKey, key, windows)
        if (record?.providerSession.transcriptPath) {
          return { key, providerSession: record.providerSession, authority }
        }
      }
      return live
    }
    const record = sleepingRecordOfKey(records, key, windows)
    if (record) {
      return { key, providerSession: record.providerSession, authority }
    }
    return live
  }

  /** Terminal agent `id`'s provider session id from the saved sleeping record of its complete
   *  persisted provider key. Metadata only, so unlike a transcript read it also answers for a WSL
   *  key; null when no record names it or the store cannot answer. Live rows are left out: an open
   *  pane already names the id through its place, and a resume-only row of an exited agent has no
   *  place, so it must not supply one. */
  async savedProviderSessionId(
    id: string,
    readSleeping: () => Readonly<Record<string, SleepingAgentSighting>>
  ): Promise<string | null> {
    const authority = this.parts.agents.authority()
    const linked = await this.parts.agents.providerKeyOf(id)
    if (
      authority !== this.parts.agents.generation ||
      !linked ||
      isReverseLookupUnavailable(linked) ||
      !linked.key
    ) {
      return null
    }
    const { key } = linked
    // A WSL record proves its distro through its connection id, so its guest path is expected;
    // a distro-less record with a guest path may be a WSL agent and never names a native key.
    const nativeOnWindows = process.platform === 'win32' && key.wslDistro === ''
    return sleepingRecordOfKey(readSleeping(), key, nativeOnWindows)?.providerSession.id ?? null
  }

  private liveTranscriptSource(
    id: string,
    authority: number
  ): TerminalAgentTranscriptSource | null {
    let best: { key: AgentProviderKey; row: EnrichedAgentHookEventPayload } | null = null
    for (const place of this.parts.agents.placesOf(id)) {
      const subject = place.canonical
        ? this.parts.canonicalStatus.subjectsByPane.get(place.paneKey)?.get(place.key)
        : undefined
      const status = subject && this.parts.canonicalStatus.store.getParent(subject)?.status
      const row = place.canonical
        ? status && structuredStatusLegacyEvent(status)
        : this.parts.rows.get(place.key)
      const key = place.canonical
        ? this.parts.agents.canonicalIdentity(place.key)?.key
        : row?.agentIdentity?.key
      if (!row?.providerSession || !key) {
        continue
      }
      // Rows of one conversation share its key; prefer one that reported the transcript path.
      const hasPath = (candidate: EnrichedAgentHookEventPayload): boolean =>
        Boolean(candidate.providerSession?.transcriptPath)
      if (
        !best ||
        (hasPath(row) && !hasPath(best.row)) ||
        (hasPath(row) === hasPath(best.row) && row.receivedAt > best.row.receivedAt)
      ) {
        best = { key, row }
      }
    }
    return best?.row.providerSession
      ? { key: best.key, providerSession: best.row.providerSession, authority }
      : null
  }

  /** The pane's terminal agent id, keyed as Copy Session ID picks its id: a confirmed live row
   *  (legacy or tmux-selected) wins even without a provider session; only an absent or
   *  unconfirmed row falls back to the pane's sleeping record. An explicit request: it waits for
   *  a pending lookup, or retries a failed one even during the backoff. */
  async idOfPane(
    paneKey: string,
    readSleeping: () => SleepingAgentSighting | undefined
  ): Promise<OrcaSessionId | null> {
    // Before selection, so a first click's lazy store start is not taken for its end.
    const authority = this.parts.agents.authority()
    const selected = this.paneAgentSighting(paneKey, readSleeping)
    if (!selected || selected.id) {
      return selected?.id ?? null
    }
    const id = await this.parts.agents.identify(selected.sighting)
    // The owner may have closed, or the pane moved to another conversation, during the wait.
    if (authority !== this.parts.agents.generation) {
      return null
    }
    const current = this.paneAgentSighting(paneKey, readSleeping)
    const asked = agentProviderKeyOf(selected.sighting)
    const now = current && agentProviderKeyOf(current.sighting)
    return asked && now && sameProviderKey(asked, now) ? id : null
  }

  private paneAgentSighting(
    paneKey: string,
    readSleeping: () => SleepingAgentSighting | undefined
  ): { sighting: ProviderSessionSighting; id?: OrcaSessionId } | null {
    const resolved = this.parts.aliases.resolve(paneKey)
    const reported = this.parts.rows.get(resolved)
    const live = reported ?? this.parts.tmuxStatus.selectedStatus(resolved)
    if (live && live.restoredUnconfirmed !== true) {
      return live.structuredHost
        ? null
        : {
            sighting: agentSightingOf(live),
            ...(live.agentIdentity?.id && this.parts.agents.isCurrent(live.agentIdentity)
              ? { id: live.agentIdentity.id }
              : {})
          }
    }
    const sleeping = readSleeping()
    // Sleeping records carry no WSL distro; a woken agent's own hook names it. A record from a
    // foreign connection (a direct SSH relay) names no conversation on this host.
    if (!sleeping || process.platform === 'win32') {
      return null
    }
    return {
      sighting: {
        agent: sleeping.agent,
        providerSession: sleeping.providerSession,
        connectionId: sleeping.connectionId ?? null
      }
    }
  }
}
