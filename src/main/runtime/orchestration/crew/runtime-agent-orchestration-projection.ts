import { restoredSessionContexts } from './visible-session-dispatch-lineage'
import type { OrchestrationTerminalCandidates } from './orchestration-terminal-candidates'
import {
  composeOrchestrationDispatch,
  resolveDispatchParties
} from './orchestration-dispatch-context'
import {
  orchestrationProjectionFacts,
  type OrchestrationProjectionFacts,
  type OrchestrationProjectionSource
} from './orchestration-projection-facts'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { FleetAgentStatusEvidence } from '../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { OrchestrationCompatibilityTerminalAuthority } from '../terminal-authority/orchestration-compatibility-authority'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { OrchestrationDb } from '../db/orchestration-db'
import { projectWorkerAttentionContext } from '../workers/reports/worker-attention-context'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { createOrchestrationProjectionScope } from './runtime-agent-orchestration-scope'
import { isRecentPresentationDispatch } from '../db/dispatch-context/dispatch-presentation'
import type { DispatchContextRow } from '../db/orchestration-records'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  createDispatchSessionLivenessReader,
  type DispatchSessionObserver
} from '../workers/lifecycle/session-worker-liveness'

export type RuntimeAgentOrchestrationDependencies = {
  /** Opens a per-pass dependency view bound to one TerminalIdentityReadContext. */
  openReadDependencies?(): RuntimeAgentOrchestrationDependencies
  captureTerminalCandidates?(): OrchestrationTerminalCandidates
  getDb(): OrchestrationDb | null
  getLeaves(): Iterable<RuntimeLeafRecord>
  getPtys(): Iterable<RuntimePtyWorktreeRecord>
  paneOf: PtyPaneOf
  capturePaneOf?(): PtyPaneOf
  issueLeafHandle(leaf: RuntimeLeafRecord): string
  issuePtyHandle(pty: RuntimePtyWorktreeRecord): string
  makePaneKey(leaf: RuntimeLeafRecord): string
  getWorktreeId(handle: string): string | null
  getHandleForPaneKey(paneKey: string): string | null
  getPaneKey(handle: string): string | null
  getDispatchAuthority(handle: string): OrchestrationCompatibilityTerminalAuthority | null
  getAgentStatusSnapshot(): readonly FleetAgentStatusEvidence[]
  getAgentStatusForPaneKey?(
    paneKey: string,
    contextForPane?: (paneKey: string) => AgentStatusOrchestrationContext | undefined
  ): readonly FleetAgentStatusEvidence[]
  getSessionRecords(): AgentSessionRecordReader | null
  terminalBindingRevision?(): number
  mainSurfacesRevision?(): unknown
}

export type DispatchProjectionOptions = {
  // Handles are process-local; pane identity still names the Dispatch after restart.
  paneKey?: string
  evidence?: FleetAgentStatusEvidence
  observeSession?: DispatchSessionObserver
  deferAttention?: boolean
}

// Projections read evidence activity and clock only; resolving each binding's Dispatch composed every row twice.
const withoutDispatchBinding = (): undefined => undefined

export class RuntimeAgentOrchestrationProjection {
  constructor(private readonly deps: RuntimeAgentOrchestrationDependencies) {}

  buildByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined {
    const deps = this.deps.openReadDependencies?.() ?? this.deps
    const raw = deps.getDb()
    const source = raw?.db ? orchestrationProjectionFacts(raw) : undefined
    if (raw?.db && !source) {
      return undefined
    }
    const live = this.presentedByPaneKey(deps, raw, source)
    const restored = source && this.restoredByPaneKey(deps, source)
    if (!live && !restored?.takeoverPanes.size) {
      return restored?.presented
    }
    // Paired snapshots keep only the first 2,000 entries. Give live work first claim.
    const contexts = live?.presented ?? {}
    if (restored) {
      for (const [paneKey, context] of Object.entries(restored.presented)) {
        contexts[paneKey] ??= context
      }
    }
    for (const pane of live?.takeoverPanes ?? []) {
      breakTakeoverCycle(contexts, pane)
    }
    for (const pane of restored?.takeoverPanes ?? []) {
      breakTakeoverCycle(contexts, pane)
    }
    return contexts
  }

  private restoredByPaneKey(
    deps: RuntimeAgentOrchestrationDependencies,
    source: OrchestrationProjectionFacts
  ) {
    const scope = createOrchestrationProjectionScope(source.view, deps)
    return source.withHistoricalReads(() =>
      restoredSessionContexts(
        source,
        [this.deps.terminalBindingRevision?.(), this.deps.mainSurfacesRevision?.()],
        scope.records,
        scope.resolve,
        scope.takeoverPanes,
        (row, paneKey) => {
          const run = row.legacy === null ? undefined : row
          return resolveDispatchParties(
            deps,
            row,
            row,
            run,
            run?.coordinator_handle,
            { handle: row.assignee_handle ?? '', paneKey },
            scope
          ).parent.paneKey
        }
      )
    )
  }

  private presentedByPaneKey(
    deps: RuntimeAgentOrchestrationDependencies,
    raw: OrchestrationDb | null,
    source: OrchestrationProjectionFacts | undefined
  ) {
    const db = source?.view ?? raw
    if (
      !db ||
      (source ? source.rows().next().done : raw?.dispatchLookup.hasAnyDispatchContexts() === false)
    ) {
      return undefined
    }
    const scope = createOrchestrationProjectionScope(db, deps)
    const contexts: Record<string, AgentStatusOrchestrationContext> = {}
    const terminals = new Map<string, Iterable<string>>()
    const terminalCandidates = deps.captureTerminalCandidates?.()
    const expanded = new Set<ReturnType<OrchestrationTerminalCandidates>>()
    for (const candidate of source?.rows() ?? []) {
      const handle =
        candidate.assignee_handle && deps.getWorktreeId(candidate.assignee_handle) !== null
          ? candidate.assignee_handle
          : candidate.assignee_pane_key
            ? deps.getHandleForPaneKey(candidate.assignee_pane_key)
            : null
      const paneKey = handle ? deps.getPaneKey(handle) : null
      for (const address of new Set([paneKey, candidate.assignee_pane_key])) {
        if (!address) {
          continue
        }
        const groups =
          terminalCandidates?.(address) ??
          (handle && paneKey ? [{ paneKey, handles: [handle] }] : [])
        if (expanded.has(groups)) {
          continue
        }
        expanded.add(groups)
        for (const group of groups) {
          if (!terminals.has(group.paneKey)) {
            terminals.set(group.paneKey, group.handles)
          }
        }
      }
    }
    const statuses =
      source && deps.getAgentStatusForPaneKey
        ? [
            ...new Set([
              ...terminals.keys(),
              ...[...source.rows()].flatMap((row) =>
                row.assignee_orca_session_id ? [scope.resolve(row.assignee_orca_session_id)] : []
              )
            ])
          ].flatMap((pane) => deps.getAgentStatusForPaneKey!(pane, withoutDispatchBinding))
        : deps.getAgentStatusSnapshot()
    const evidenceByPaneKey = new Map(
      statuses.map((evidence) => [evidence.activity.paneKey, evidence])
    )
    const sessions = createDispatchSessionLivenessReader(db, statuses, scope.records)
    const observeSession = sessions.observe
    const batchAttention =
      typeof db.terminalListing.getWorkerAttentionFactsForDispatches === 'function'
    for (const [paneKey, handles] of terminals) {
      for (const handle of handles) {
        const context = this.getForHandle(
          handle,
          db,
          {
            paneKey,
            evidence: evidenceByPaneKey.get(paneKey),
            observeSession,
            deferAttention: batchAttention
          },
          scope,
          deps
        )
        if (context) {
          contexts[paneKey] = context
          break
        }
      }
    }
    for (const [paneKey, { dispatch }] of scope.sessionDispatches()) {
      if (!contexts[paneKey]) {
        contexts[paneKey] = this.projectDispatch(
          dispatch,
          dispatch.assignee_handle ?? '',
          db,
          {
            paneKey,
            evidence: evidenceByPaneKey.get(paneKey),
            observeSession,
            deferAttention: batchAttention
          },
          scope,
          deps
        )
      }
    }
    const entries = Object.entries(contexts)
    if (entries.length === 0) {
      return undefined
    }
    if (batchAttention) {
      const now = scope.now
      const factsByDispatch = db.terminalListing.getWorkerAttentionFactsForDispatches(
        entries.map(([, context]) => context.dispatchId),
        now
      )
      for (const [paneKey, context] of entries) {
        const facts = factsByDispatch.get(context.dispatchId)
        if (facts) {
          contexts[paneKey] = {
            ...context,
            attention: projectWorkerAttentionContext({
              facts,
              isRoot: facts.isRoot,
              evidence: evidenceByPaneKey.get(paneKey),
              session: sessions.observed(context.dispatchId),
              now
            })
          }
        }
      }
    }
    return { presented: contexts, takeoverPanes: scope.takeoverPanes }
  }

  getForPaneKey(paneKey: string): AgentStatusOrchestrationContext | undefined {
    const raw = this.deps.getDb()
    if (!raw) {
      return undefined
    }
    const source = raw.db ? orchestrationProjectionFacts(raw) : undefined
    if (raw.db && !source) {
      return undefined
    }
    const db = source?.view ?? raw
    const scope = createOrchestrationProjectionScope(db, this.deps)
    const statuses =
      this.deps.getAgentStatusForPaneKey?.(paneKey, withoutDispatchBinding) ??
      this.deps.getAgentStatusSnapshot().filter((entry) => entry.activity.paneKey === paneKey)
    const options = {
      paneKey,
      evidence: statuses.at(-1),
      observeSession: createDispatchSessionLivenessReader(db, statuses, scope.records).observe
    }
    const groups = this.deps.captureTerminalCandidates?.()(paneKey)
    const fallback = this.deps.getHandleForPaneKey(paneKey)
    const handles =
      groups?.find((group) => group.paneKey === paneKey)?.handles ?? (fallback ? [fallback] : [])
    for (const handle of handles) {
      const terminal = this.getForHandle(handle, db, options, scope)
      if (terminal) {
        return terminal
      }
    }
    const parsed = parsePaneKey(paneKey)
    const prefix = 'structured-agent-session-'
    if (!parsed?.tabId.startsWith(prefix)) {
      return undefined
    }
    const session = parsed.tabId.slice(prefix.length)
    if (chatPaneKey(session) !== paneKey) {
      return undefined
    }
    const ids = new Set([session])
    const visit = (id: string) => {
      for (const predecessor of scope.records?.listClearedFrom?.(id) ?? []) {
        if (!ids.has(predecessor)) {
          ids.add(predecessor)
          visit(predecessor)
        }
      }
    }
    visit(session)
    // Old record readers have no predecessor index; only their compatibility path enumerates.
    if (scope.records && !scope.records.listClearedFrom) {
      for (const record of scope.records.listRecords()) {
        ids.add(record.sessionId)
      }
    }
    const candidate = scope.sessionDispatches([...ids]).get(paneKey)
    return candidate
      ? this.projectDispatch(
          candidate.dispatch,
          candidate.dispatch.assignee_handle ?? '',
          db,
          options,
          scope
        )
      : undefined
  }

  getForHandle(
    handle: string,
    db: OrchestrationProjectionSource | null = this.deps.getDb(),
    options: DispatchProjectionOptions = {},
    scope = createOrchestrationProjectionScope(db, this.deps),
    deps = this.deps
  ): AgentStatusOrchestrationContext | undefined {
    const facts = db?.db ? orchestrationProjectionFacts(db, scope.now) : undefined
    if (db?.db && !facts) {
      return undefined
    }
    if (facts && facts.view !== db) {
      db = facts.view
      scope = createOrchestrationProjectionScope(db, deps, scope.now)
    }
    const { paneKey } = options
    const dispatch =
      db?.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey) ??
      this.getRecent(handle, db, scope.now)
    if (!dispatch) {
      return undefined
    }
    const read = () => this.projectDispatch(dispatch, handle, db, options, scope, deps)
    return facts ? facts.withDispatch(dispatch.id, read) : read()
  }

  private projectDispatch(
    dispatch: DispatchContextRow,
    handle: string,
    db: OrchestrationProjectionSource | null,
    options: DispatchProjectionOptions,
    scope: ReturnType<typeof createOrchestrationProjectionScope>,
    deps = this.deps
  ): AgentStatusOrchestrationContext {
    const facts = db?.db ? orchestrationProjectionFacts(db, scope.now) : undefined
    if (facts && db !== facts.view) {
      db = facts.view
    }
    return facts
      ? facts.withDispatch(dispatch.id, () =>
          composeOrchestrationDispatch(deps, dispatch, handle, db, options, scope)
        )
      : composeOrchestrationDispatch(deps, dispatch, handle, db, options, scope)
  }

  private getRecent(handle: string, db: OrchestrationProjectionSource | null, now: number) {
    const dispatch = db?.dispatchLookup.getLatestDispatchForTerminal(handle)
    return dispatch && isRecentPresentationDispatch(dispatch, now) ? dispatch : undefined
  }
}

/** A helper from a separate Run can take over an ancestor's Run. Only cut a link that leads back to it. */
function breakTakeoverCycle(
  rows: Record<string, AgentStatusOrchestrationContext>,
  pane: string
): void {
  const coordinator = rows[pane]
  if (!coordinator) {
    return
  }
  const seen = new Set<string>()
  let parent = coordinator.parentPaneKey ?? coordinator.restoredParentPaneKey
  while (parent && !seen.has(parent)) {
    if (parent === pane) {
      if (coordinator.restoredParentPaneKey) {
        // A restored row exists only to nest it. Leave the cached snapshot intact.
        delete rows[pane]
      } else {
        delete coordinator.parentPaneKey
        delete coordinator.parentTerminalHandle
      }
      return
    }
    seen.add(parent)
    parent = rows[parent]?.parentPaneKey ?? rows[parent]?.restoredParentPaneKey
  }
}
