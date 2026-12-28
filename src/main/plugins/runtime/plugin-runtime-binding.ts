import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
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
import { pluginAgentTaskTitles } from './plugin-agent-task-titles'
import type { CrewActivityPart } from '../../runtime/orchestration/crew/crew-activity-part'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import type { DispatcherOptions } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import type { AgentWorkersPart } from '../../runtime/orchestration/workers/agent-workers-part'
import type { TerminalInputPart } from '../../runtime/terminal/input/terminal-input-part'
import type { TerminalQueriesPart } from '../../runtime/terminal/query/terminal-queries-part'
import type { PluginRuntimeRpc } from '../workers/host-api/plugin-host-runtime-call'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceContext,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import {
  readPluginWorkspaceTabRows,
  type PluginTabSnapshotSource
} from '../workers/host-api/plugin-workspace-tabs'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'

type PluginEvents = {
  emitEvent(event: PluginEventName, payload: unknown): void
  /** Whether any approved worker or open panel listens, so unheard events cost nothing. */
  wantsEvent(event: PluginEventName): boolean
}

type RuntimeDelegateSource = Omit<
  PluginRuntimeDelegate,
  | 'listAgentStatuses'
  | 'listAgentTaskTitles'
  | 'callRuntime'
  | 'resolveActiveWorktreeContext'
  | 'listTerminals'
  | 'sendTerminal'
  | 'readWorkspaceTabRows'
  | 'onWorkspaceTabsChanged'
> & {
  requireStore(): { getSettings(): { notifications?: NotificationSettings } }
  parts: {
    crew: Pick<CrewActivityPart, 'listAgentTasksByPaneKey'>
    input: Pick<TerminalInputPart, 'sendTerminal'>
    queries: Pick<TerminalQueriesPart, 'listTerminals'>
    workers: Pick<AgentWorkersPart, 'resolveActiveWorktreeContext'>
    /** The tab lists the runtime already holds; absent where it tracks none. */
    tabs?: {
      mobileSessionTabsByWorktree: { get(worktreeId: string): PluginTabSnapshotSource | undefined }
      readRemoteLayoutWorkspace(
        environmentId: string,
        worktreeId: string
      ): PluginTabSnapshotSource | undefined
      readRemotePublishedLayout?(
        environmentId: string,
        worktreeId: string
      ): PublishedWorkspaceLayout | undefined
      onWorkspaceTabsChanged?: PluginRuntimeDelegate['onWorkspaceTabsChanged']
    }
  }
}

const WORKSPACE_CHANGE_DEBOUNCE_MS = 150

/** Local and SSH workspaces share the local tab list; each paired server has its own. */
function tabListHostKey(executionHostId: string | null | undefined): string {
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID
}

/** Main's runtime, plus the hook server's agent rows, as the plugin host's delegate. */
export function pluginRuntimeDelegate(
  runtime: RuntimeDelegateSource,
  agentStatuses: () => readonly PluginAgentStatusRow[],
  callRuntime?: PluginRuntimeRpc
): PluginRuntimeDelegate {
  const { tabs } = runtime.parts
  return {
    ...(callRuntime ? { callRuntime } : {}),
    resolveActiveWorktreeContext: () => runtime.parts.workers.resolveActiveWorktreeContext(),
    listTerminals: (...args) => runtime.parts.queries.listTerminals(...args),
    sendTerminal: (...args) => runtime.parts.input.sendTerminal(...args),
    // Under the notifications switch, as an owner notice is: off reaches neither the desktop nor phones.
    dispatchPluginNotification: async (input) =>
      runtime.requireStore().getSettings().notifications?.enabled === false
        ? { delivered: false }
        : runtime.dispatchPluginNotification(input),
    listAgentStatuses: agentStatuses,
    listAgentTaskTitles: pluginAgentTaskTitles(() => runtime.parts.crew.listAgentTasksByPaneKey()),
    ...(tabs
      ? {
          readWorkspaceTabRows: (worktreeId: string, executionHostId?: string) => {
            try {
              return readPluginWorkspaceTabRows(worktreeId, {
                hostId: executionHostId,
                // Keyed reads only: listing tabs would refresh every PTY provider.
                localSnapshot: (id) => tabs.mobileSessionTabsByWorktree.get(id),
                remoteSnapshot: (environmentId, id) =>
                  tabs.readRemoteLayoutWorkspace(environmentId, id),
                remotePublishedLayout: (environmentId, id) =>
                  tabs.readRemotePublishedLayout?.(environmentId, id)
              })
            } catch {
              // A malformed snapshot row must never break the context's other fields.
              return undefined
            }
          }
        }
      : {}),
    ...(tabs?.onWorkspaceTabsChanged
      ? {
          onWorkspaceTabsChanged: (listener) =>
            tabs.onWorkspaceTabsChanged?.(listener) ?? (() => {})
        }
      : {})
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
  installPluginHookRunner(service, runtime)
  const stopOpenedTerminalPruning = installPluginOpenedTerminalPruning(service)
  registerCleanup?.(stopOpenedTerminalPruning)
  const stopAutomationOwnershipEnd = installPluginAutomationOwnershipEnd(service, runtime)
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
  executionHostId: string | null
}> {
  const context = await delegate.resolveActiveWorktreeContext().catch(() => null)
  const terminals = context
    ? await listWorkspaceTerminals(delegate, context.worktreeId).catch(() => [])
    : []
  // Tabs are read for the host the context resolved on, even if focus has moved since.
  const tabRows = context
    ? delegate.readWorkspaceTabRows?.(context.worktreeId, context.executionHostId)
    : undefined
  return {
    change: { context: projectPluginWorkspaceContext(context, terminals, tabRows) },
    worktreeId: context?.worktreeId ?? null,
    executionHostId: context?.executionHostId ?? null
  }
}

/**
 * `workspace.changed`: after workspace session writes settle (focus moves, terminals open, close
 * or are renamed), re-read the context and emit when it differs from the last one sent.
 * Why: compare by worktree id too, so focus moving between identical-looking workspaces still emits.
 */
export function watchPluginWorkspaceContext(input: {
  delegate: PluginRuntimeDelegate
  events: PluginEvents
  onSessionWritten: (listener: () => void) => () => void
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  delayMs?: number
}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let last: string | null = null
  let focused: { hostKey: string; worktreeId: string } | null = null
  let checkSeq = 0
  let disposed = false
  const forget = (): void => {
    last = null
    focused = null
    // A read still running belongs to subscribers that left.
    checkSeq++
  }
  const check = async (): Promise<void> => {
    timer = null
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    const seq = ++checkSeq
    const { change, worktreeId, executionHostId } = await readPluginWorkspaceChange(input.delegate)
    // A slower read of an earlier focus must not overwrite the newer one's state.
    if (disposed || seq !== checkSeq) {
      return
    }
    focused = worktreeId ? { hostKey: tabListHostKey(executionHostId), worktreeId } : null
    const signature = JSON.stringify({ worktreeId, change })
    if (signature !== last) {
      last = signature
      input.events.emitEvent('workspace.changed', change)
    }
  }
  const schedule = (): void => {
    // Nobody listens: no timer, and the next subscriber is told the current context anyway.
    if (!input.events.wantsEvent('workspace.changed')) {
      forget()
      return
    }
    timer ??= setTimeout(() => void check(), input.delayMs ?? WORKSPACE_CHANGE_DEBOUNCE_MS)
  }
  const stopSession = input.onSessionWritten(schedule)
  // A folder workspace rename reaches the context through the catalog, not the session.
  const stopCatalog = input.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains)) {
      schedule()
    }
  })
  // Tab order, titles and membership change in the tab list, which no session write may follow.
  const stopTabs =
    input.delegate.onWorkspaceTabsChanged?.((change) => {
      if (!input.events.wantsEvent('workspace.changed')) {
        forget()
        return
      }
      // Exact keys: the tab list is read by exact host and worktree id.
      if (
        focused === null ||
        (tabListHostKey(change.executionHostId) === focused.hostKey &&
          (change.worktreeId === null || change.worktreeId === focused.worktreeId))
      ) {
        schedule()
      }
    }) ?? (() => {})
  return () => {
    disposed = true
    stopSession()
    stopCatalog()
    stopTabs()
    if (timer) {
      clearTimeout(timer)
    }
  }
}
