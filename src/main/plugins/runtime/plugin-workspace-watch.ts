import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { savedWorkspaceCatalog } from '../../persistence/profile-save-domains'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type {
  PluginActiveAgentResolution,
  PluginActiveAgentTarget
} from '../workers/host-api/plugin-active-agent-projection'
import {
  projectPluginWorkspaceContext,
  type PluginWorkspaceContext,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import { listWorkspaceTerminals, type PluginEvents } from './plugin-runtime-binding'

const WORKSPACE_CHANGE_DEBOUNCE_MS = 150
// Short: a click, an agent starting or a session id arriving should not wait on a save.
const IDENTITY_CHANGE_DEBOUNCE_MS = 25

function readActiveAgent(
  delegate: PluginRuntimeDelegate,
  context: { worktreeId: string; executionHostId?: ExecutionHostId },
  terminals: readonly PluginWorkspaceTerminal[]
): PluginActiveAgentResolution {
  try {
    return (
      delegate.resolveActiveAgent?.(context, terminals) ?? { activeAgent: undefined, target: {} }
    )
  } catch {
    // `activeAgent` is optional: a failed read leaves the rest of the context intact.
    return { activeAgent: undefined, target: {} }
  }
}

/**
 * The `workspace.changed` payload for the context as it is now, plus the focused worktree id the
 * watcher dedupes on (kept out of the payload because it can embed a provider path), the host it
 * was resolved on, and what a later `activeAgent` change must touch.
 */
export async function readPluginWorkspaceChange(delegate: PluginRuntimeDelegate): Promise<{
  change: { context: PluginWorkspaceContext }
  worktreeId: string | null
  executionHostId?: ExecutionHostId
  terminals: readonly PluginWorkspaceTerminal[]
  target: PluginActiveAgentTarget
}> {
  const context = await delegate.resolveActiveWorktreeContext().catch(() => null)
  const terminals = context
    ? await listWorkspaceTerminals(delegate, context.worktreeId).catch(() => [])
    : []
  const { activeAgent, target } = context
    ? readActiveAgent(delegate, context, terminals)
    : { activeAgent: undefined, target: {} }
  return {
    change: { context: projectPluginWorkspaceContext(context, terminals, activeAgent) },
    worktreeId: context?.worktreeId ?? null,
    ...(context?.executionHostId ? { executionHostId: context.executionHostId } : {}),
    terminals,
    target
  }
}

/** Where a noisy source's change happened, so a watcher can skip what the focus does not show. */
export type PluginIdentityChange = {
  worktreeId?: string
  paneKey?: string
  sessionIds?: readonly string[]
  environmentId?: string
}

type WatchedFocus = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  terminals: readonly PluginWorkspaceTerminal[]
  /** Undefined while the context leaves it out, which differs from a known `null`. */
  activeAgent: string | undefined
  target: PluginActiveAgentTarget
}

function touchesFocus(focus: WatchedFocus, change: PluginIdentityChange): boolean {
  const { target } = focus
  if (change.worktreeId !== undefined && !worktreeIdsEqual(change.worktreeId, focus.worktreeId)) {
    return false
  }
  if (change.environmentId !== undefined && change.environmentId !== target.environmentId) {
    return false
  }
  if (change.paneKey !== undefined) {
    const prefix = target.tabId === undefined ? null : `${target.tabId}:`
    if (!prefix || !change.paneKey.startsWith(prefix)) {
      return false
    }
    if (target.leafId && change.paneKey !== `${prefix}${target.leafId}`) {
      return false
    }
  }
  return (
    change.sessionIds === undefined ||
    (target.sessionId !== undefined && change.sessionIds.includes(target.sessionId))
  )
}

/**
 * `workspace.changed`: after workspace session writes settle (focus moves, terminals open, close
 * or are renamed), re-read the context and emit when it differs from the last one sent.
 * Why: compare by worktree id too, so focus moving between identical-looking workspaces still emits.
 * `identityTriggers` are sources that move the focused tab or its agent without a session write (a
 * click, hook rows, chat records, a paired host's layout). Each reports where it happened; one that
 * touches the focus re-reads the agent from memory and, when that moved, the whole context. Nothing
 * is armed while no plugin listens, and a slow older read never overwrites a newer one.
 */
export function watchPluginWorkspaceContext(input: {
  delegate: PluginRuntimeDelegate
  events: PluginEvents
  onSessionWritten: (listener: () => void) => () => void
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  identityTriggers?: readonly ((notify: (change?: PluginIdentityChange) => void) => () => void)[]
  delayMs?: number
  identityDelayMs?: number
}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let identityTimer: ReturnType<typeof setTimeout> | null = null
  let last: string | null = null
  let focus: WatchedFocus | null = null
  // Whether a read has seen the context since a plugin began listening.
  let checked = false
  let generation = 0
  let disposed = false
  const forget = (): void => {
    last = null
    focus = null
    checked = false
    // A read still running belongs to subscribers that left.
    generation++
  }
  const check = async (): Promise<void> => {
    timer = null
    if (disposed) {
      return
    }
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    const mine = ++generation
    const read = await readPluginWorkspaceChange(input.delegate)
    if (disposed || mine !== generation) {
      return
    }
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    checked = true
    focus = read.worktreeId
      ? {
          worktreeId: read.worktreeId,
          ...(read.executionHostId ? { executionHostId: read.executionHostId } : {}),
          terminals: read.terminals,
          activeAgent: JSON.stringify(read.change.context?.activeAgent),
          target: read.target
        }
      : null
    const signature = JSON.stringify({ worktreeId: read.worktreeId, change: read.change })
    if (signature !== last) {
      last = signature
      input.events.emitEvent('workspace.changed', read.change)
    }
  }
  const schedule = (): void => {
    if (disposed) {
      return
    }
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    timer ??= setTimeout(() => void check(), input.delayMs ?? WORKSPACE_CHANGE_DEBOUNCE_MS)
  }
  const checkIdentity = (): void => {
    identityTimer = null
    if (disposed) {
      return
    }
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    if (!checked) {
      // The first listener arrived after the last read: nothing is known yet to compare against.
      void check()
      return
    }
    if (!focus) {
      return
    }
    const { activeAgent, target } = readActiveAgent(input.delegate, focus, focus.terminals)
    // Why the target too: two plain shells can read the same, and later changes name the new pane.
    if (
      JSON.stringify(activeAgent) !== focus.activeAgent ||
      JSON.stringify(target) !== JSON.stringify(focus.target)
    ) {
      void check()
    }
  }
  const scheduleIdentity = (change?: PluginIdentityChange): void => {
    if (disposed) {
      return
    }
    // Why: a change nobody heard must not leave a baseline a later listener's replay disagrees with.
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    if (checked && (!focus || (change && !touchesFocus(focus, change)))) {
      return
    }
    identityTimer ??= setTimeout(
      checkIdentity,
      input.identityDelayMs ?? IDENTITY_CHANGE_DEBOUNCE_MS
    )
  }
  const stopSession = input.onSessionWritten(schedule)
  // A folder workspace rename reaches the context through the catalog, not the session.
  const stopCatalog = input.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains)) {
      schedule()
    }
  })
  const stopIdentity = (input.identityTriggers ?? []).map((subscribe) =>
    subscribe(scheduleIdentity)
  )
  return () => {
    disposed = true
    stopSession()
    stopCatalog()
    for (const stop of stopIdentity) {
      stop()
    }
    for (const pending of [timer, identityTimer]) {
      if (pending) {
        clearTimeout(pending)
      }
    }
    timer = null
    identityTimer = null
  }
}

type HookRowIdentity = { paneKey: string; worktreeId?: string | null }

/** Committed row changes cover a first status, an Orca session id settling after the hook, a
 *  dismissed row and a cleared pane, none of which is an enriched status. */
export function watchPluginHookRows(
  hookServer: {
    subscribeStatusRowMutations(
      listener: (mutation: {
        before: HookRowIdentity | null
        after: HookRowIdentity | null
      }) => void
    ): () => void
  },
  notify: (change: PluginIdentityChange) => void
): () => void {
  return hookServer.subscribeStatusRowMutations(({ before, after }) => {
    for (const row of [before, after]) {
      if (row) {
        notify({ paneKey: row.paneKey, ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}) })
      }
    }
  })
}
