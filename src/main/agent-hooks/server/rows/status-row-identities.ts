import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  type AgentIdentityClient,
  AgentIdentityWorkerClient
} from '../../identity/agent-identity-worker-client'
import { agentIdentityDatabasePath, sameProviderKey } from '../../identity/agent-provider-key'
import {
  agentSightingOf,
  PaneAgentIdentities,
  type SettledAgentIdentityPlace
} from '../../identity/pane-agent-identities'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookTranscriptPolls } from '../turns/hook-transcript-polls'
import type { CanonicalStatusRows } from './canonical-status-rows'
import type { HookStatusRows } from './hook-status-rows'
import type { StatusPublisher } from './status-publisher'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import { structuredStatusLegacyEvent } from './structured-status-event'

/** Names terminal agents: each row gets its id when it is admitted, so walks and publications only copy it. */
export class StatusRowIdentities {
  private databasePath: { from: string | null; path: string | null } = { from: null, path: null }
  readonly agents: PaneAgentIdentities

  constructor(
    private readonly parts: {
      statusFile: Pick<StatusPersistence, 'filePath' | 'setFilePath'>
      rows: Pick<HookStatusRows, 'get' | 'write'>
      canonicalStatus: CanonicalStatusRows
      transcriptPolls: Pick<HookTranscriptPolls, 'replaceRow'>
      publisher: Pick<StatusPublisher, 'publishIdentity'>
    }
  ) {
    this.agents = new PaneAgentIdentities(
      () => this.identityDatabasePath(),
      (settled) => this.publishSettled(settled),
      () => this.createAgentIdentityClient()
    )
  }

  /** Read on every admission, so derived once per status path. */
  private identityDatabasePath(): string | null {
    const from = this.parts.statusFile.filePath
    if (from !== this.databasePath.from) {
      this.databasePath = { from, path: from ? agentIdentityDatabasePath(from) : null }
    }
    return this.databasePath.path
  }

  /** The status path names the identity store, so each change ends or starts its authority
   *  here, outside any admission. */
  setStatusFilePath(path: string | null): void {
    this.parts.statusFile.setFilePath(path)
    this.agents.syncAuthority()
  }

  /** One lazy identity worker per hook-server owner. */
  protected createAgentIdentityClient(): AgentIdentityClient {
    return new AgentIdentityWorkerClient()
  }

  /** Before a row is admitted. */
  readonly prepareRow = (
    entry: AgentHookEventPayload,
    previous: AgentHookEventPayload | undefined
  ): void => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched rows only; the shared view declares their base event type.
    const row = entry as EnrichedAgentHookEventPayload
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    const before = previous as EnrichedAgentHookEventPayload | undefined
    const identity = this.agents.assign(
      agentSightingOf(row),
      row.agentIdentity ?? before?.agentIdentity
    )
    if (identity) {
      row.agentIdentity = identity
    } else {
      delete row.agentIdentity
    }
  }

  /** After a row was admitted or removed. */
  readonly rowChanged = (key: string, entry: AgentHookEventPayload | undefined): void => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched rows only; the shared view declares their base event type.
    const identity = (entry as EnrichedAgentHookEventPayload | undefined)?.agentIdentity
    this.agents.setPlace(key, key.split('\0', 1)[0] ?? key, identity)
  }

  /** A committed answer, or the end of the authority that gave one, re-stamps the current rows
   *  on its key and republishes each as a projection: status, clocks and order stay as they are. */
  private publishSettled(settled: SettledAgentIdentityPlace[]): void {
    const projections: EnrichedAgentHookEventPayload[] = []
    for (const { place, paneKey, canonicalSubject, identity } of settled) {
      if (canonicalSubject) {
        const { subjectsByPane, store } = this.parts.canonicalStatus
        const subject = subjectsByPane.get(paneKey)?.get(canonicalSubject)
        const status = subject && store.getParent(subject)?.status
        if (status) {
          projections.push({ ...structuredStatusLegacyEvent(status), agentIdentity: identity })
        }
        continue
      }
      const row = this.parts.rows.get(place)
      const carried = row?.agentIdentity
      // The row may have moved on to another key since the request; only its own key settles.
      if (
        !carried ||
        !sameProviderKey(carried.key, identity.key) ||
        this.agents.isCurrent(carried) ||
        (carried.pending && identity.pending)
      ) {
        continue
      }
      const next = { ...row, agentIdentity: identity }
      if (this.parts.rows.write(next)) {
        this.parts.transcriptPolls.replaceRow(row, next)
        projections.push(next)
      }
    }
    for (const projection of projections) {
      this.parts.publisher.publishIdentity(projection)
    }
  }
}
