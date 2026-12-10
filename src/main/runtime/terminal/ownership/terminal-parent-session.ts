import type { OrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../shared/orchestration/orchestration-session-caller-codes'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { canonicalOrcaSessionId } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  lookupOrcaAgentSession,
  sessionTabPlaceCheck
} from '../../orchestration/mailbox/routing/structured-session-mail-address'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  captureParentSessionAdmissionEpoch,
  enforceParentSessionAdmissionFence,
  expandParentSessionLineageIds,
  resolveCanonicalParentSessionRoot
} from './terminal-parent-session-fence'

export {
  beginParentSessionCloseFence,
  beginParentSessionCloseForSession,
  enforceParentSessionAdmissionFence,
  expandParentSessionLineageIds,
  resolveParentSessionIdsForClose
} from './terminal-parent-session-fence'

import {
  closeTerminalsBoundToParentSessions,
  type ParentSessionTerminalCleanupRuntime
} from './terminal-parent-session-cleanup'

export {
  closeTerminalsBoundToParentSessions,
  type ParentSessionBoundCleanupTarget,
  type ParentSessionTerminalCleanupRuntime
} from './terminal-parent-session-cleanup'

export type ResolvedTerminalParentSession = {
  parentSessionId: string
  parentSessionTitle: string | null
  admissionEpoch: number
}

function parentSessionTitleFromRecord(record: AgentSessionConversationView): string | null {
  return record.conversationName?.trim() || defaultAgentChatLabel(record.provider)
}

function throwProviderSessionIdError(
  suppliedId: string,
  orcaSessionId: string,
  store: AgentSessionRecordReader,
  action: 'create' | 'list'
): never {
  const root = isOrcaSessionId(orcaSessionId)
    ? canonicalOrcaSessionId(orcaSessionId, store)
    : orcaSessionId
  const suffix = action === 'create' ? ' No terminal was created.' : ''
  throw Object.assign(
    new Error(
      `${suppliedId} is the provider's own session id, not an Orca session ID. Use ${ORCA_SESSION_ADDRESS_PREFIX}${root} instead.${suffix}`
    ),
    { code: CODES.providerId }
  )
}

function liveLineageRecord(
  store: AgentSessionRecordReader,
  rootId: string,
  fallback: AgentSessionConversationView
): AgentSessionConversationView {
  const running = resolveLineageRunningSession(store, rootId)
  return running.kind === 'unverifiable' ? fallback : running.record
}

/** Validate that `parentSessionId` names an open structured Orca chat session and return its canonical `/clear` root. */
export async function resolveTerminalParentSession(
  runtime: { ensureStructuredAgentSessionHost(): Promise<unknown> },
  parentSessionId: OrcaSessionId
): Promise<ResolvedTerminalParentSession> {
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const store = readAgentSessionRecordStore()
  if (store) {
    const found = lookupOrcaAgentSession(store, parentSessionId)
    if (found.kind === 'provider-id') {
      throwProviderSessionIdError(parentSessionId, found.orcaSessionId, store, 'create')
    }
    if (found.kind === 'found') {
      const rootId = resolveCanonicalParentSessionRoot(found.record.sessionId, store)
      const liveRecord = liveLineageRecord(store, rootId, found.record)
      if (sessionTabPlaceCheck(store)(liveRecord.sessionId) === 'closed') {
        throw Object.assign(
          new Error(`Orca agent session ${rootId} is closed. No terminal was created.`),
          { code: CODES.unknown }
        )
      }
      return {
        parentSessionId: rootId,
        parentSessionTitle: parentSessionTitleFromRecord(liveRecord),
        admissionEpoch: captureParentSessionAdmissionEpoch(rootId)
      }
    }
  }
  throw Object.assign(
    new Error(
      `No open Orca chat session ${parentSessionId} exists on this host. No terminal was created.`
    ),
    { code: CODES.unknown }
  )
}

/** Resolve a `terminal.list --parent-session` filter: reject known provider aliases, expand `/clear` lineage, and allow queries for deleted parents. */
export async function resolveTerminalParentSessionFilter(
  runtime: { ensureStructuredAgentSessionHost(): Promise<unknown> },
  parentSessionId: OrcaSessionId
): Promise<ReadonlySet<string>> {
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const store = readAgentSessionRecordStore()
  if (store) {
    const found = lookupOrcaAgentSession(store, parentSessionId)
    if (found.kind === 'provider-id') {
      throwProviderSessionIdError(parentSessionId, found.orcaSessionId, store, 'list')
    }
  }
  return expandParentSessionLineageIds([parentSessionId], store)
}

/** Synchronous display title lookup for a parent session ID, preferring the live lineage record over any saved snapshot. */
export function resolveTerminalParentSessionTitle(
  parentSessionId: string,
  fallbackTitle?: string | null
): string | null {
  const store = readAgentSessionRecordStore()
  if (store) {
    const found = lookupOrcaAgentSession(store, parentSessionId)
    if (found.kind === 'found') {
      const rootId = resolveCanonicalParentSessionRoot(found.record.sessionId, store)
      return parentSessionTitleFromRecord(liveLineageRecord(store, rootId, found.record))
    }
  }
  return fallbackTitle?.trim() || null
}

function findSavedTerminalTab(
  session: Pick<WorkspaceSessionState, 'tabsByWorktree'> | null | undefined,
  worktreeId: string,
  tabId: string | null | undefined
): TerminalTab | undefined {
  return tabId
    ? session?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    : undefined
}

export function readPtyParentSessionFields(
  pty: Pick<RuntimePtyWorktreeRecord, 'worktreeId' | 'parentSessionId' | 'parentSessionTitle'>,
  session: Pick<WorkspaceSessionState, 'tabsByWorktree'> | null | undefined,
  tabId: string | null | undefined
): { parentSessionId: string; parentSessionTitle: string | null } | Record<string, never> {
  return readTerminalParentSessionFields({ pty, session, worktreeId: pty.worktreeId, tabId })
}

/** Read durable parent-session ownership from either the live PTY record or the persisted terminal tab. */
export function readTerminalParentSessionFields(args: {
  pty?: Pick<RuntimePtyWorktreeRecord, 'parentSessionId' | 'parentSessionTitle'> | null
  session?: Pick<WorkspaceSessionState, 'tabsByWorktree'> | null
  worktreeId: string
  tabId?: string | null
}): { parentSessionId: string; parentSessionTitle: string | null } | Record<string, never> {
  const savedTab = findSavedTerminalTab(args.session, args.worktreeId, args.tabId)
  const parentSessionId = args.pty?.parentSessionId ?? savedTab?.parentSessionId ?? null
  if (!parentSessionId) {
    return {}
  }
  const fallbackTitle = args.pty?.parentSessionTitle ?? savedTab?.parentSessionTitle ?? null
  return {
    parentSessionId,
    parentSessionTitle: resolveTerminalParentSessionTitle(parentSessionId, fallbackTitle)
  }
}

export function parentSessionCreateOptions(
  parentSession: Pick<
    ResolvedTerminalParentSession,
    'parentSessionId' | 'parentSessionTitle'
  > | null,
  keepOpen: boolean
): { parentSessionId?: string; parentSessionTitle?: string; parentSessionKeepOpen?: true } {
  if (!parentSession) {
    return {}
  }
  return {
    parentSessionId: parentSession.parentSessionId,
    ...(parentSession.parentSessionTitle
      ? { parentSessionTitle: parentSession.parentSessionTitle }
      : {}),
    ...(keepOpen ? { parentSessionKeepOpen: true as const } : {})
  }
}

export function parentSessionSpawnArgs(opts: {
  parentSessionId?: string
  parentSessionTitle?: string
  parentSessionKeepOpen?: true
}): { parentSessionId?: string; parentSessionTitle?: string; parentSessionKeepOpen?: true } {
  return {
    ...(opts.parentSessionId ? { parentSessionId: opts.parentSessionId } : {}),
    ...(opts.parentSessionTitle ? { parentSessionTitle: opts.parentSessionTitle } : {}),
    ...(opts.parentSessionKeepOpen ? { parentSessionKeepOpen: true as const } : {})
  }
}

export function applyParentSessionToPtyRecord(
  pty: Pick<
    RuntimePtyWorktreeRecord,
    'parentSessionId' | 'parentSessionTitle' | 'parentSessionKeepOpen'
  >,
  opts: { parentSessionId?: string; parentSessionTitle?: string; parentSessionKeepOpen?: true }
): void {
  if (opts.parentSessionId) {
    pty.parentSessionId = opts.parentSessionId
  }
  if (opts.parentSessionTitle) {
    pty.parentSessionTitle = opts.parentSessionTitle
  }
  if (opts.parentSessionKeepOpen) {
    pty.parentSessionKeepOpen = true
  }
}

export async function finalizeTerminalCreateParentSession<
  T extends {
    isReattach?: boolean
    handle: string
    worktreeId: string
    tabId?: string
    ptyId?: string | null
    parentSessionId?: string | null
    parentSessionTitle?: string | null
    savedStartupCwd?: string
  }
>(
  runtime: Partial<ParentSessionTerminalCleanupRuntime>,
  parentSession: ResolvedTerminalParentSession | null,
  keepOpen: boolean,
  terminal: T
): Promise<Omit<T, 'savedStartupCwd'>> {
  await enforceParentSessionAdmissionFence(runtime, parentSession, keepOpen, terminal)
  const { savedStartupCwd: _omitted, ...publicTerminal } = {
    ...terminal,
    ...parentSessionReplyFields(
      terminal.parentSessionId,
      terminal.isReattach ? null : parentSession,
      terminal.parentSessionTitle
    )
  }
  return publicTerminal
}

export async function completeParentSessionClose(
  runtime: Partial<ParentSessionTerminalCleanupRuntime>,
  handle: { sessionIds: ReadonlySet<string>; markClosed: () => void } | null
): Promise<void> {
  if (!handle) {
    return
  }
  handle.markClosed()
  await closeTerminalsBoundToParentSessions(runtime, [...handle.sessionIds], {
    preExpandedIds: handle.sessionIds
  })
}

export function parentSessionReplyForCreate(
  adoptedStablePane: boolean,
  pty: Pick<RuntimePtyWorktreeRecord, 'parentSessionId' | 'parentSessionTitle'> | null | undefined,
  launchOpts: { parentSessionId?: string; parentSessionTitle?: string }
): { parentSessionId: string; parentSessionTitle: string | null } | Record<string, never> {
  const id = adoptedStablePane
    ? pty?.parentSessionId
    : (pty?.parentSessionId ?? launchOpts.parentSessionId)
  const title = adoptedStablePane
    ? pty?.parentSessionTitle
    : (pty?.parentSessionTitle ?? launchOpts.parentSessionTitle)
  return parentSessionReplyFields(id, null, title)
}

export const resolveOptionalParent = (
  runtime: { ensureStructuredAgentSessionHost(): Promise<unknown> },
  parentSessionId: OrcaSessionId | undefined
): Promise<ResolvedTerminalParentSession | null> =>
  parentSessionId ? resolveTerminalParentSession(runtime, parentSessionId) : Promise.resolve(null)

export {
  finalizeTerminalCreateParentSession as finalizeCreate,
  parentSessionReplyForCreate as replyForCreate
}

export function parentSessionReplyFields(
  parentSessionId: string | null | undefined,
  fallback?: Pick<ResolvedTerminalParentSession, 'parentSessionId' | 'parentSessionTitle'> | null,
  savedTitle?: string | null
): { parentSessionId: string; parentSessionTitle: string | null } | Record<string, never> {
  if (parentSessionId) {
    return {
      parentSessionId,
      parentSessionTitle: resolveTerminalParentSessionTitle(
        parentSessionId,
        savedTitle ?? fallback?.parentSessionTitle
      )
    }
  }
  return fallback
    ? {
        parentSessionId: fallback.parentSessionId,
        parentSessionTitle: fallback.parentSessionTitle
      }
    : {}
}
