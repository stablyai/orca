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
import type { CrewActivityPart } from '../../runtime/orchestration/crew/crew-activity-part'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import type { DispatcherOptions } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import type { AgentWorkersPart } from '../../runtime/orchestration/workers/agent-workers-part'
import type { RuntimeMobileNotificationController } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { TerminalInputPart } from '../../runtime/terminal/input/terminal-input-part'
import type { TerminalQueriesPart } from '../../runtime/terminal/query/terminal-queries-part'
import type { PluginRuntimeRpc } from '../workers/host-api/plugin-host-runtime-call'
import {
  pluginGrantedWorkspaceContext,
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceContext,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import type { MobileSessionSnapshotsByWorktree } from '../../runtime/session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { PluginEventAudience } from '../events/plugin-event-delivery'
import { pluginActiveTab } from './plugin-active-tab'
import type {
  AgentHookStatusRowIdentity,
  AgentHookStatusRowMutation
} from '../../agent-hooks/server/rows/status-subscribers'

type PluginEvents = {
  emitEvent(event: PluginEventName, payload: unknown, audience?: PluginEventAudience): void
  /** Whether any approved worker or open panel listens, so unheard events cost nothing. */
  wantsEvent(event: PluginEventName): boolean
}

type RuntimeDelegateSource = {
  parts: {
    events: { mobileNotifications: Pick<RuntimeMobileNotificationController, 'dispatchPlugin'> }
    host: { requireStore(): { getSettings(): { notifications?: NotificationSettings } } }
    crew: Pick<CrewActivityPart, 'listAgentTasksByPaneKey'>
    input: Pick<TerminalInputPart, 'sendTerminal'>
    queries: Pick<TerminalQueriesPart, 'listTerminals'>
    tabs: { mobileSessionTabsByWorktree: Pick<MobileSessionSnapshotsByWorktree, 'get'> }
    workers: Pick<AgentWorkersPart, 'resolveActiveWorktreeContext'>
  }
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
  callRuntime?: PluginRuntimeRpc
): PluginRuntimeDelegate {
  return {
    ...(callRuntime ? { callRuntime } : {}),
    resolveActiveWorktreeContext: () => runtime.parts.workers.resolveActiveWorktreeContext(),
    listTerminals: (...args) => runtime.parts.queries.listTerminals(...args),
    readActiveTab: (worktreeId) =>
      pluginActiveTab(runtime.parts.tabs.mobileSessionTabsByWorktree.get(worktreeId)),
    sendTerminal: (...args) => runtime.parts.input.sendTerminal(...args),
    // Under the notifications switch, as an owner notice is: off reaches neither the desktop nor phones.
    dispatchPluginNotification: async (input) => {
      const settings = runtime.parts.host.requireStore().getSettings().notifications
      return settings?.enabled === false
        ? { delivered: false }
        : runtime.parts.events.mobileNotifications.dispatchPlugin(input, settings)
    },
    listAgentStatuses: agentStatuses,
    listAgentTaskTitles: pluginAgentTaskTitles(() => runtime.parts.crew.listAgentTasksByPaneKey())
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
    pluginRuntimeRpc(runtime, resolved.methods, resolved.lazyGroups)
  )
  service.setRuntimeDelegate(delegate)
  installPluginHookRunner(service, runtime.parts.records)
  const stopOpenedTerminalPruning = installPluginOpenedTerminalPruning(service)
  registerCleanup?.(stopOpenedTerminalPruning)
  const stopAutomationOwnershipEnd = installPluginAutomationOwnershipEnd(
    service,
    runtime.parts.commands.automations
  )
  registerCleanup?.(stopAutomationOwnershipEnd)
  const stopMcpServerSync = installPluginMcpServerSync(service, () => {
    runtime.parts.events.notifyMcpServersChanged()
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
 * The `workspace.changed` payload for the context as it is now, plus the focused worktree id the
 * watcher dedupes on (kept out of the payload because it can embed a provider path).
 */
export async function readPluginWorkspaceChange(delegate: PluginRuntimeDelegate): Promise<{
  change: { context: PluginWorkspaceContext }
  worktreeId: string | null
}> {
  const context = await delegate.resolveActiveWorktreeContext().catch(() => null)
  const terminals = context
    ? await listWorkspaceTerminals(delegate, context.worktreeId).catch(() => [])
    : []
  const tab = context ? (delegate.readActiveTab?.(context.worktreeId) ?? null) : null
  const active = { tab, agentStatuses: tab ? (delegate.listAgentStatuses?.() ?? []) : [] }
  return {
    change: { context: projectPluginWorkspaceContext(context, terminals, active) },
    worktreeId: context?.worktreeId ?? null
  }
}

/** Which plugins a context change is news to: everyone, only `agent:read` holders, or nobody. */
function pluginWorkspaceChangeAudience(
  previous: { full: string; shared: string } | null,
  next: { full: string; shared: string }
): 'all' | PluginEventAudience | null {
  if (next.shared !== previous?.shared) {
    return 'all'
  }
  // Only `activeSessionId` moved, which plugins without `agent:read` never see.
  return next.full !== previous.full ? { alsoRequires: 'agent:read' } : null
}

/** The parts of an agent row that `activeSessionId` reads: where the row is, and its session. */
function agentRowKey(row: AgentHookStatusRowIdentity | null): string {
  return row
    ? JSON.stringify([row.paneKey, row.worktreeId, row.terminalHandle, row.providerSession?.id])
    : ''
}

/**
 * `workspace.changed`: after workspace session writes settle (focus moves, terminals open, close
 * or are renamed), the focused workspace's tab in front or focused pane changes, or an agent row
 * gains, loses or changes its session, re-read the context and emit when it differs from the last
 * one sent.
 * Why: compare by worktree id too, so focus moving between identical-looking workspaces still emits.
 */
export function watchPluginWorkspaceContext(input: {
  delegate: PluginRuntimeDelegate
  events: PluginEvents
  onSessionWritten: (listener: () => void) => () => void
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  /** Each write that may move a workspace's tab in front or focused pane. */
  onTabSelectionChanged?: (listener: (worktreeId: string) => void) => () => void
  /** Each agent status row change; `activeSessionId` is read from those rows. */
  onAgentRowChanged?: (listener: (mutation: AgentHookStatusRowMutation) => void) => () => void
  delayMs?: number
}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let last: { full: string; shared: string; worktreeId: string | null } | null = null
  let started = 0
  const check = async (): Promise<void> => {
    timer = null
    if (!input.events.wantsEvent('workspace.changed')) {
      // A read still running was for subscribers that are gone.
      started++
      last = null
      return
    }
    const read = ++started
    const { change, worktreeId } = await readPluginWorkspaceChange(input.delegate)
    // Why: a slow read can finish after a newer one. Its context is out of date, and its worktree
    // would make the tab filter below drop the focused workspace's next tab switch.
    if (read !== started) {
      return
    }
    const next = {
      full: JSON.stringify({ worktreeId, change }),
      shared: JSON.stringify({
        worktreeId,
        change: { context: pluginGrantedWorkspaceContext(change.context, []) }
      }),
      worktreeId
    }
    const audience = pluginWorkspaceChangeAudience(last, next)
    last = next
    if (audience === 'all') {
      input.events.emitEvent('workspace.changed', change)
    } else if (audience) {
      input.events.emitEvent('workspace.changed', change, audience)
    }
  }
  const schedule = (): void => {
    timer ??= setTimeout(() => void check(), input.delayMs ?? WORKSPACE_CHANGE_DEBOUNCE_MS)
  }
  const stopSession = input.onSessionWritten(schedule)
  // A folder workspace rename reaches the context through the catalog, not the session.
  const stopCatalog = input.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains)) {
      schedule()
    }
  })
  // Why: background workspaces republish their tab lists too; only the focused one can change
  // the context, and a focus move itself arrives as a session write.
  const stopTabs = input.onTabSelectionChanged?.((worktreeId) => {
    if (!last || last.worktreeId === worktreeId) {
      schedule()
    }
  })
  // Why: a working or idle change alone cannot move the session id, and rows change state often.
  const stopAgentRows = input.onAgentRowChanged?.(({ before, after }) => {
    if (agentRowKey(before) !== agentRowKey(after)) {
      schedule()
    }
  })
  return () => {
    // Drops a read still running, so nothing is sent after the watcher stops.
    started++
    stopSession()
    stopCatalog()
    stopTabs?.()
    stopAgentRows?.()
    if (timer) {
      clearTimeout(timer)
    }
  }
}
