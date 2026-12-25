import { TmuxAgentHookOwner } from '#shared/agent-hook-listener/presence/tmux-agent-hook-owner'
import type { TmuxManagedPty } from '#shared/agent-hook-listener/presence/tmux-agent-hook-contract'
import { commitTmuxSelectedStatus } from '#shared/agent-hook-listener/presence/tmux-selected-status'
import {
  serializeAgentStatusSubject,
  type AgentStatusPtySubject
} from '#shared/agent-status/contracts/agent-status-subject'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { structuredStatusLegacyEvent } from './server-structured-status-row'
import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentStatusClearIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { CanonicalStatusRows } from './canonical-status-rows'
import type { LaunchAuthority } from './launch-authority'
import type { LocalHookAdmission } from './local-hook-admission'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { tmuxCliWriterEvent } from './cli-writer-observation'
import { agentSightingOf, type PaneAgentIdentities } from '../identity/pane-agent-identities'
import { firstHookHeardObserver } from '../../telemetry/agent-hook-telemetry'

type TmuxPaneStatusHost = {
  canonical: CanonicalStatusRows
  agentIdentities: PaneAgentIdentities
  localHooks: LocalHookAdmission
  authority: LaunchAuthority
  env: () => string
  /** True when the pane's fences refuse `event` (or any live hook). */
  isRetired: (paneKey: string, event?: AgentHookEventPayload) => boolean
  /** Clears the pane's own hook row and leaves the tmux agents inside it. */
  clearPane: (
    paneKey: string,
    options: { preserveTmuxInnerSubjects: true; statusUnavailable?: true }
  ) => void
  commitRow: (
    before: EnrichedAgentHookEventPayload | undefined,
    after: EnrichedAgentHookEventPayload | undefined
  ) => void
  rowsChanged: () => void
  publish: (row: EnrichedAgentHookEventPayload) => void
  paneCleared: (clear: AgentStatusClearIpcPayload) => void
}

/** Status of the agents inside a pane's tmux; the attachment's selected one speaks for the pane. */
export class TmuxPaneStatus {
  private ownerInstance: TmuxAgentHookOwner | undefined
  private rootResolver: (paneKey: string) => Promise<TmuxManagedPty | null> = async () => null

  constructor(private readonly host: TmuxPaneStatusHost) {}

  setManagedPtyResolver(resolver: (paneKey: string) => Promise<TmuxManagedPty | null>): void {
    this.rootResolver = resolver
  }

  private get owner(): TmuxAgentHookOwner {
    this.ownerInstance ??= new TmuxAgentHookOwner({
      store: () => this.host.canonical.store,
      getRoot: (paneKey) => this.rootResolver(paneKey),
      isRetired: (paneKey) => this.host.isRetired(paneKey),
      canPublish: (event) =>
        !event.source ||
        this.host.localHooks.allowLocalHook?.(event.source, event.paneKey) !== false,
      publish: (event, observedAt, subject, stateStartedAt, visibleStateStartedAt) =>
        this.publishSelected(event, observedAt, subject, stateStartedAt, visibleStateStartedAt),
      unavailable: (paneKey, subject) => {
        if (this.host.isRetired(paneKey)) {
          return
        }
        if (subject && !this.host.canonical.subjectsByPane.has(paneKey)) {
          this.host.canonical.subjectsByPane.set(
            paneKey,
            new Map([[serializeAgentStatusSubject(subject), subject]])
          )
          this.host.canonical.store.applyMutation({ parent: { subject } })
        }
        this.clearSelected(paneKey, true)
        this.host.clearPane(paneKey, { preserveTmuxInnerSubjects: true, statusUnavailable: true })
      }
    })
    return this.ownerInstance
  }

  /** Commits the attachment's selected terminal status and publishes it like a hook row. */
  private publishSelected(
    event: AgentHookEventPayload,
    observedAt: number,
    subject: AgentStatusPtySubject,
    stateStartedAt: number | undefined,
    visibleStateStartedAt?: number
  ): void {
    if (this.host.isRetired(event.paneKey, event)) {
      return
    }
    this.host.clearPane(event.paneKey, { preserveTmuxInnerSubjects: true })
    const previous = this.host.canonical.store.getParent(subject)?.status
    const status = commitTmuxSelectedStatus(
      this.host.canonical.store,
      subject,
      event,
      observedAt,
      stateStartedAt,
      undefined,
      visibleStateStartedAt
    )
    if (!status) {
      return
    }
    const key = this.host.canonical.list(event.paneKey, subject)
    const committed = structuredStatusLegacyEvent(status)
    // A tmux-selected terminal agent is named at commit, like a legacy row at admission.
    const agentIdentity = this.host.agentIdentities.assignCanonical(
      key,
      event.paneKey,
      agentSightingOf(committed)
    )
    const after = {
      ...committed,
      ...(agentIdentity ? { agentIdentity } : {}),
      source: event.source,
      hookEventName: event.hookEventName,
      hasExplicitPrompt: event.hasExplicitPrompt,
      launchToken: event.launchToken,
      promptInteractionKey: event.promptInteractionKey
    }
    this.host.commitRow(previous && structuredStatusLegacyEvent(previous), after)
    this.host.authority.observe(after)
    this.host.rowsChanged()
    this.host.publish(tmuxCliWriterEvent(after))
    if (this.host.localHooks.firstLocalHook) {
      const agent =
        normalizeAgentHookWriteTarget(event.source ?? after.payload.agentType ?? '') ?? undefined
      this.host.localHooks.firstLocalHook(event.paneKey, agent)
    }
    if (firstHookHeardObserver.onHook && event.isReplay !== true) {
      firstHookHeardObserver.onHook(after.payload.agentType, 'local', event.paneKey)
    }
  }

  ingest(source: AgentHookSource, body: unknown): Promise<boolean> {
    return this.host.localHooks.accepts(source, body)
      ? this.owner.ingest(source, body, this.host.env(), () =>
          this.host.localHooks.accepts(source, body)
        )
      : Promise.resolve(true)
  }

  clearPane(paneKey: string): void {
    this.ownerInstance?.clearPane(paneKey)
    this.clearSelected(paneKey)
  }

  clearTab(tabId: string): void {
    this.ownerInstance?.clearTab(tabId)
    for (const paneKey of this.host.canonical.subjectsByPane.keys()) {
      if (paneKey.startsWith(`${tabId}:`)) {
        this.clearSelected(paneKey)
      }
    }
  }

  selectedStatus(paneKey: string) {
    for (const [key, subject] of this.host.canonical.subjectsByPane.get(paneKey) ?? []) {
      if (subject.kind !== 'pty') {
        continue
      }
      const status = this.host.canonical.store.getParent(subject)?.status
      if (status) {
        const agentIdentity = this.host.agentIdentities.canonicalIdentity(key)
        const row = structuredStatusLegacyEvent(status)
        return agentIdentity ? { ...row, agentIdentity } : row
      }
    }
    return undefined
  }

  deleteSelected(paneKey: string) {
    const previous = this.selectedStatus(paneKey)
    if (!previous) {
      return undefined
    }
    for (const [key, subject] of this.host.canonical.subjectsByPane.get(paneKey) ?? []) {
      if (subject.kind === 'pty') {
        this.host.canonical.store.applyMutation({ parent: { subject } })
        this.host.agentIdentities.dropCanonical(key)
      }
    }
    return previous
  }

  private clearSelected(paneKey: string, unavailable = false): void {
    const subjects = this.host.canonical.subjectsByPane.get(paneKey)
    let changed = false
    for (const [key, subject] of subjects ?? []) {
      if (subject.kind !== 'pty') {
        continue
      }
      const previous = this.host.canonical.store.getParent(subject)?.status
      if (
        !this.host.canonical.store.applyMutation(
          unavailable ? { parent: { subject } } : { removeParent: subject }
        )
      ) {
        continue
      }
      this.host.agentIdentities.dropCanonical(key)
      if (!unavailable) {
        subjects?.delete(key)
        this.host.canonical.listingOrder.delete(key)
      }
      if (previous) {
        this.host.commitRow(structuredStatusLegacyEvent(previous), undefined)
      }
      changed = true
    }
    if (subjects?.size === 0) {
      this.host.canonical.subjectsByPane.delete(paneKey)
    }
    if (changed) {
      this.host.rowsChanged()
      this.host.paneCleared({
        paneKey,
        ...(unavailable ? { statusUnavailable: true as const } : {})
      })
    }
  }

  stop(): void {
    this.ownerInstance?.stop()
    this.ownerInstance = undefined
  }
}
