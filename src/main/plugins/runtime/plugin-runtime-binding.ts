import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import type { AgentStatusOrchestrationContext } from '../../../shared/agent-status/contracts/agent-status-types'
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
import type { PluginActiveAgent } from '../workers/host-api/plugin-active-agent-projection'
import { resolvePluginActiveAgent, type PluginActiveAgentSources } from './plugin-active-agent'
import { localPluginChatSources } from './plugin-active-agent-chat'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceContext,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'

type PluginEvents = {
  emitEvent(event: PluginEventName, payload: unknown): void
  /** Whether any approved worker or open panel listens, so unheard events cost nothing. */
  wantsEvent(event: PluginEventName): boolean
}

type RuntimeDelegateSource = Omit<
  PluginRuntimeDelegate,
  'listAgentStatuses' | 'listAgentTaskTitles' | 'callRuntime'
> & {
  listAgentTasksByPaneKey(): Readonly<Record<string, PluginAgentTask>>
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
  resolveActiveAgent?: PluginRuntimeDelegate['resolveActiveAgent']
): PluginRuntimeDelegate {
  return {
    ...(callRuntime ? { callRuntime } : {}),
    ...(resolveActiveAgent ? { resolveActiveAgent } : {}),
    resolveActiveWorktreeContext: () => runtime.resolveActiveWorktreeContext(),
    listTerminals: (...args) => runtime.listTerminals(...args),
    sendTerminal: (...args) => runtime.sendTerminal(...args),
    dispatchPluginNotification: (input) => runtime.dispatchPluginNotification(input),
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
  sessions?: Pick<
    PluginActiveAgentSources,
    'getWorkspaceSession' | 'getRemoteLayoutSnapshotWorkspace'
  >
): PluginRuntimeDelegate {
  const statuses = pluginAgentStatuses(hookServer)
  const resolved =
    'methods' in methodsOrConfig ? methodsOrConfig : { methods: methodsOrConfig, lazyGroups }
  const delegate = pluginRuntimeDelegate(
    runtime,
    statuses,
    pluginRuntimeRpc(runtime, resolved.methods, resolved.lazyGroups),
    sessions
      ? (worktreeId, terminals) =>
          resolvePluginActiveAgent(
            { ...sessions, ...localPluginChatSources, agentStatuses: statuses },
            { worktreeId, terminals }
          )
      : undefined
  )
  service.setRuntimeDelegate(delegate)
  installPluginHookRunner(service, runtime)
  installPluginOpenedTerminalPruning(service)
  installPluginAutomationOwnershipEnd(service, runtime)
  installPluginMcpServerSync(service, () => {
    runtime.notifyMcpServersChanged()
    void sharedMcpProcesses.reconcile(mcpHostListFolder()).catch(() => {})
  })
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

function readActiveAgent(
  delegate: PluginRuntimeDelegate,
  worktreeId: string,
  terminals: readonly PluginWorkspaceTerminal[]
): PluginActiveAgent | null | undefined {
  try {
    return delegate.resolveActiveAgent?.(worktreeId, terminals)
  } catch {
    // `activeAgent` is optional: a failed read leaves the rest of the context intact.
    return undefined
  }
}

/**
 * The `workspace.changed` payload for the context as it is now, plus the focused worktree id the
 * watcher dedupes on (kept out of the payload because it can embed a provider path).
 */
export async function readPluginWorkspaceChange(delegate: PluginRuntimeDelegate): Promise<{
  change: { context: PluginWorkspaceContext }
  worktreeId: string | null
  terminals: readonly PluginWorkspaceTerminal[]
}> {
  const context = await delegate.resolveActiveWorktreeContext().catch(() => null)
  const terminals = context
    ? await listWorkspaceTerminals(delegate, context.worktreeId).catch(() => [])
    : []
  const activeAgent = context ? readActiveAgent(delegate, context.worktreeId, terminals) : undefined
  return {
    change: { context: projectPluginWorkspaceContext(context, terminals, activeAgent) },
    worktreeId: context?.worktreeId ?? null,
    terminals
  }
}

/**
 * `workspace.changed`: after workspace session writes settle (focus moves, terminals open, close
 * or are renamed), re-read the context and emit when it differs from the last one sent.
 * Why: compare by worktree id too, so focus moving between identical-looking workspaces still emits.
 * `identityTriggers` are noisy sources (agent hook rows, chat records, a paired host's layout): they
 * only re-read the context when the focused tab's agent identity moved, since each full read lists
 * terminals.
 */
export function watchPluginWorkspaceContext(input: {
  delegate: PluginRuntimeDelegate
  events: PluginEvents
  onSessionWritten: (listener: () => void) => () => void
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  identityTriggers?: readonly ((notify: () => void) => () => void)[]
  delayMs?: number
}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let identityTimer: ReturnType<typeof setTimeout> | null = null
  let last: string | null = null
  let focus: {
    worktreeId: string
    terminals: readonly PluginWorkspaceTerminal[]
    activeAgent: string
  } | null = null
  const delayMs = input.delayMs ?? WORKSPACE_CHANGE_DEBOUNCE_MS
  const check = async (): Promise<void> => {
    timer = null
    if (!input.events.wantsEvent('workspace.changed')) {
      last = null
      focus = null
      return
    }
    const { change, worktreeId, terminals } = await readPluginWorkspaceChange(input.delegate)
    focus = worktreeId
      ? { worktreeId, terminals, activeAgent: JSON.stringify(change.context?.activeAgent ?? null) }
      : null
    const signature = JSON.stringify({ worktreeId, change })
    if (signature !== last) {
      last = signature
      input.events.emitEvent('workspace.changed', change)
    }
  }
  const schedule = (): void => {
    timer ??= setTimeout(() => void check(), delayMs)
  }
  const checkIdentity = (): void => {
    identityTimer = null
    if (timer || !focus || !input.events.wantsEvent('workspace.changed')) {
      return
    }
    const now = JSON.stringify(
      readActiveAgent(input.delegate, focus.worktreeId, focus.terminals) ?? null
    )
    if (now !== focus.activeAgent) {
      schedule()
    }
  }
  const scheduleIdentity = (): void => {
    identityTimer ??= setTimeout(checkIdentity, delayMs)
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
  }
}
