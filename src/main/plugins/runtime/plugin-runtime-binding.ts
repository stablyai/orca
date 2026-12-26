import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import type { AgentStatusOrchestrationContext } from '../../../shared/agent-status/contracts/agent-status-types'
import type { NotificationSettings } from '../../../shared/notifications/notification-settings-types'
import { savedWorkspaceCatalog } from '../../persistence/profile-save-domains'
import type { PluginAgentStatusChangedPayload } from '../../../shared/plugins/events/plugin-events'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../../shared/plugins/workers/plugin-host-api-workspace-context'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginService } from '../plugin-service'
import { installPluginHookRunner } from '../hooks/plugin-hook-participants'
import { installPluginOpenedTerminalPruning } from '../workers/host-api/plugin-opened-terminals'
import { installPluginAutomationOwnershipEnd } from '../contributions/plugin-automation-ownership'
import { installPluginMcpServerSync } from '../contributions/plugin-mcp-server-sync'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { sharedMcpProcesses } from '../../mcp-servers/shared-process/shared-mcp-processes'
import { installPluginResidentWorkerWarmer } from '../workers/worker-admission/plugin-resident-worker'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import type { DispatcherOptions } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import type { PluginRuntimeRpc } from '../workers/host-api/plugin-host-runtime-call'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { pluginFrameWindowOf } from './plugin-frame-window'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceContext,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'

type PluginEvents = {
  /** `window` scopes `workspace.changed`: null is main's, a window key that window's panels. */
  emitEvent(event: PluginEventName, payload: unknown, window?: string | null): void
  /** Whether any approved worker or open panel listens, so unheard events cost nothing. */
  wantsEvent(event: PluginEventName): boolean
  /** The secondary windows drawing an open panel that listens; absent where none are drawn. */
  listeningWindows?(event: PluginEventName): ReadonlySet<string>
  /** Counts replays of `event` delivered to panels in `window` (null is main's). */
  replayCount?(event: PluginEventName, window: string | null): number
}

type RuntimeDelegateSource = Omit<
  PluginRuntimeDelegate,
  | 'listAgentStatuses'
  | 'listAgentTaskTitles'
  | 'callRuntime'
  | 'resolveActiveWorktreeContext'
  | 'frameWindowOf'
> & {
  listAgentTasksByPaneKey(): Readonly<Record<string, PluginAgentTask>>
  /** The stored session's focus, or the workspace named (null: a window that shows none). */
  resolveActiveWorktreeContext(
    workspace?: WindowWorkspaceRef | null
  ): ReturnType<PluginRuntimeDelegate['resolveActiveWorktreeContext']>
  windowOwnership: { activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null }
  requireStore(): { getSettings(): { notifications?: NotificationSettings } }
}

type PluginAgentTask = Pick<AgentStatusOrchestrationContext, 'taskTitle' | 'dispatchStatus'>

const TASK_TITLES_TTL_MS = 1000
// A dispatch that ended leaves its pane, which then runs no task.
const ENDED_DISPATCH: ReadonlySet<PluginAgentTask['dispatchStatus']> = new Set([
  'completed',
  'failed',
  'circuit_broken'
])

/**
 * Each pane's active dispatched task title, by pane key: only that it runs one and its title,
 * never the dispatch's records. Kept for a second, since building it reads the orchestration
 * database and plugins may poll `agents.list`.
 */
function pluginAgentTaskTitles(
  read: () => Readonly<Record<string, PluginAgentTask>>
): () => ReadonlyMap<string, string> {
  let last: { at: number; titles: ReadonlyMap<string, string> } | null = null
  return () => {
    const now = Date.now()
    if (last && now - last.at < TASK_TITLES_TTL_MS) {
      return last.titles
    }
    const titles = new Map(
      Object.entries(read()).flatMap(([paneKey, task]) =>
        ENDED_DISPATCH.has(task.dispatchStatus) ? [] : [[paneKey, task.taskTitle ?? ''] as const]
      )
    )
    last = { at: now, titles }
    return titles
  }
}

const WORKSPACE_CHANGE_DEBOUNCE_MS = 150

/** Main's runtime, plus the hook server's agent rows, as the plugin host's delegate. */
export function pluginRuntimeDelegate(
  runtime: RuntimeDelegateSource,
  agentStatuses: () => readonly PluginAgentStatusRow[],
  callRuntime?: PluginRuntimeRpc,
  frameWindowOf?: (webContentsId: number) => string | null
): PluginRuntimeDelegate {
  return {
    ...(callRuntime ? { callRuntime } : {}),
    ...(frameWindowOf ? { frameWindowOf } : {}),
    // Why: a secondary window's frames see what that window shows, not the main window's focus.
    resolveActiveWorktreeContext: (windowKey) =>
      windowKey
        ? runtime.resolveActiveWorktreeContext(runtime.windowOwnership.activeWorkspaceOf(windowKey))
        : runtime.resolveActiveWorktreeContext(),
    listTerminals: (...args) => runtime.listTerminals(...args),
    sendTerminal: (...args) => runtime.sendTerminal(...args),
    // Under the notifications switch, as an owner notice is: off reaches neither the desktop nor phones.
    dispatchPluginNotification: async (input) =>
      runtime.requireStore().getSettings().notifications?.enabled === false
        ? { delivered: false }
        : runtime.dispatchPluginNotification(input),
    listAgentStatuses: agentStatuses,
    listAgentTaskTitles: pluginAgentTaskTitles(() => runtime.listAgentTasksByPaneKey())
  }
}

/** The agent statuses plugins read (`listAgentStatuses`, `agent.listSessions`). A teammate's agent
 *  on this host is listed as a paired computer's is, in the Home it runs in; any other row is the
 *  hook server's own. */
export function pluginAgentStatuses(hookServer: {
  getStatusSnapshot(): readonly PluginAgentStatusRow[]
}): () => readonly PluginAgentStatusRow[] {
  return () =>
    hookServer.getStatusSnapshot().map((row) => {
      const home = row.worktreeId ? toWireWorkspaceId(row.worktreeId) : row.worktreeId
      return home === row.worktreeId ? row : { ...row, worktreeId: home }
    })
}

/** Binds the plugin host to main's runtime: its delegate, and the hooks Orca's own code runs. */
export function bindPluginRuntime(
  service: PluginService,
  runtime: OrcaRuntimeService,
  hookServer: { getStatusSnapshot(): readonly PluginAgentStatusRow[] },
  methodsOrConfig:
    | DispatcherOptions['methods']
    | Pick<DispatcherOptions, 'methods' | 'lazyGroups'> = DEFAULT_RPC_DISPATCH_CONFIG,
  lazyGroups?: DispatcherOptions['lazyGroups'],
  registerCleanup?: (cleanup: () => void) => void
): PluginRuntimeDelegate {
  const statuses = pluginAgentStatuses(hookServer)
  const resolved =
    'methods' in methodsOrConfig ? methodsOrConfig : { methods: methodsOrConfig, lazyGroups }
  const delegate = pluginRuntimeDelegate(
    runtime,
    statuses,
    pluginRuntimeRpc(runtime, resolved.methods, resolved.lazyGroups),
    pluginFrameWindowOf
  )
  service.setRuntimeDelegate(delegate)
  installPluginHookRunner(service, runtime)
  const stopOpenedTerminalPruning = installPluginOpenedTerminalPruning(service)
  registerCleanup?.(stopOpenedTerminalPruning)
  const stopAutomationOwnershipEnd = installPluginAutomationOwnershipEnd(service, runtime)
  registerCleanup?.(stopAutomationOwnershipEnd)
  const stopMcpServerSync = installPluginMcpServerSync(service, () => {
    runtime.notifyMcpServersChanged()
    void sharedMcpProcesses.reconcile(mcpHostListFolder()).catch(() => {})
  })
  registerCleanup?.(stopMcpServerSync)
  installPluginResidentWorkerWarmer(service)
  return delegate
}

async function listWorkspaceTerminals(
  delegate: PluginRuntimeDelegate,
  worktreeId: string
): Promise<PluginWorkspaceTerminal[]> {
  const { terminals } = await delegate.listTerminals(
    `id:${worktreeId}`,
    PLUGIN_WORKSPACE_TERMINAL_LIMIT,
    { includeVisualLayouts: false }
  )
  return terminals.map(pluginWorkspaceTerminal)
}

/**
 * `agent.status.changed` with the pane's `terminalId` and title, in arrival order. The lookup runs
 * only while some plugin listens: events queued behind a slow lookup share one terminal listing per
 * workspace, and are dropped once the last listener goes away.
 */
export function createPluginAgentStatusForwarder(
  delegate: PluginRuntimeDelegate,
  events: PluginEvents
): (project: () => PluginAgentStatusChangedPayload | null, terminalHandle?: string) => void {
  type Pending = { payload: PluginAgentStatusChangedPayload; terminalHandle?: string }
  const pending: Pending[] = []
  let draining = false
  const drain = async (): Promise<void> => {
    // Why: start a microtask later so a synchronous burst lands in one batch.
    await Promise.resolve()
    try {
      while (pending.length > 0) {
        const batch = pending.splice(0)
        const lookups = new Map<string, Promise<PluginWorkspaceTerminal[]>>()
        for (const { payload, terminalHandle } of batch) {
          // Why: each listing refreshes every PTY provider and host. Interest is rechecked here,
          // not only on admission, so a backlog left by a closed panel stops running inventories.
          if (!events.wantsEvent('agent.status.changed')) {
            pending.length = 0
            return
          }
          const { workspaceId } = payload
          let lookup = workspaceId ? lookups.get(workspaceId) : undefined
          if (workspaceId && !lookup) {
            lookup = listWorkspaceTerminals(delegate, workspaceId).catch(() => [])
            lookups.set(workspaceId, lookup)
          }
          const terminals = lookup ? await lookup : []
          const terminal = terminalForPane(terminals, { paneKey: payload.paneKey, terminalHandle })
          try {
            events.emitEvent('agent.status.changed', {
              ...payload,
              ...(terminal ? { terminalId: terminal.id } : {}),
              ...(terminal?.title ? { title: terminal.title } : {})
            })
          } catch {
            // Why: one failed delivery must not drop the rest of the batch or strand the queue.
          }
        }
      }
    } finally {
      // Why: cleared in the same turn as the last empty-queue check, so no event can strand.
      draining = false
    }
  }
  return (project, terminalHandle) => {
    if (!events.wantsEvent('agent.status.changed')) {
      return
    }
    const payload = project()
    if (!payload) {
      return
    }
    pending.push({ payload, terminalHandle })
    if (!draining) {
      draining = true
      void drain()
    }
  }
}

/**
 * The `workspace.changed` payload for the context as it is now (main's, or with `windowKey` that
 * secondary window's), plus the focused worktree id the watcher dedupes on (kept out of the
 * payload because it can embed a provider path).
 */
export async function readPluginWorkspaceChange(
  delegate: PluginRuntimeDelegate,
  windowKey?: string
): Promise<{
  change: { context: PluginWorkspaceContext }
  worktreeId: string | null
}> {
  const context = await delegate.resolveActiveWorktreeContext(windowKey).catch(() => null)
  const terminals = context
    ? await listWorkspaceTerminals(delegate, context.worktreeId).catch(() => [])
    : []
  return {
    change: { context: projectPluginWorkspaceContext(context, terminals) },
    worktreeId: context?.worktreeId ?? null
  }
}

/**
 * `workspace.changed`: after workspace session writes settle (focus moves, terminals open, close
 * or are renamed), re-read the context and emit when it differs from the last one sent. Main's
 * goes to workers and main's panels; each secondary window with a listening panel gets its own.
 * Why: compare by worktree id too, so focus moving between identical-looking workspaces still emits.
 */
export function watchPluginWorkspaceContext(input: {
  delegate: PluginRuntimeDelegate
  events: PluginEvents
  onSessionWritten: (listener: () => void) => () => void
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  /** Windows opening, closing or showing another workspace, which no session write reports. */
  onWindowsChanged?: (listener: () => void) => () => void
  /** A replay reached a window's panels after the last check, which only a new check reads. */
  onReplayed?: (listener: () => void) => () => void
  delayMs?: number
}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  // By window key; null is main's.
  const last = new Map<string | null, string>()
  // Why: checks can overlap (a window switch starts one while an older read is pending), so only
  // the newest read per window may update the cache and emit.
  const reads = new Map<string | null, number>()
  const emitFor = async (window: string | null): Promise<void> => {
    const read = (reads.get(window) ?? 0) + 1
    reads.set(window, read)
    // Why: a panel that subscribed since the last emit got its context from the bridge's replay,
    // which this cache never saw; counting this window's replays makes the next change reach it.
    // Captured before the read so a replay landing during it is never folded into this signature.
    const replays = input.events.replayCount?.('workspace.changed', window) ?? 0
    const { change, worktreeId } = await readPluginWorkspaceChange(
      input.delegate,
      window ?? undefined
    )
    if (reads.get(window) !== read) {
      return
    }
    if ((input.events.replayCount?.('workspace.changed', window) ?? 0) !== replays) {
      // Why: a replay reached this window's panels while the read waited; either may be stale.
      schedule()
      return
    }
    const signature = JSON.stringify({ worktreeId, change, replays })
    if (signature !== last.get(window)) {
      last.set(window, signature)
      input.events.emitEvent('workspace.changed', change, window)
    }
  }
  const check = async (): Promise<void> => {
    timer = null
    const windows: (string | null)[] = input.events.wantsEvent('workspace.changed')
      ? [null, ...(input.events.listeningWindows?.('workspace.changed') ?? [])]
      : []
    // Why: a window that stops listening re-subscribes through the bridge's replay, not this cache,
    // and a read still pending for it must not publish over that replay.
    for (const window of reads.keys()) {
      if (!windows.includes(window)) {
        last.delete(window)
        reads.set(window, (reads.get(window) ?? 0) + 1)
      }
    }
    await Promise.all(windows.map(emitFor))
  }
  const schedule = (): void => {
    timer ??= setTimeout(() => void check(), input.delayMs ?? WORKSPACE_CHANGE_DEBOUNCE_MS)
  }
  const stopSession = input.onSessionWritten(schedule)
  const stopWindows = input.onWindowsChanged?.(schedule)
  const stopReplays = input.onReplayed?.(schedule)
  // A folder workspace rename reaches the context through the catalog, not the session.
  const stopCatalog = input.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains)) {
      schedule()
    }
  })
  return () => {
    stopSession()
    stopWindows?.()
    stopReplays?.()
    stopCatalog()
    if (timer) {
      clearTimeout(timer)
    }
  }
}
