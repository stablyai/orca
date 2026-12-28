import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import {
  PLUGIN_EVENT_CAPABILITY,
  pluginEventCapabilityGranted
} from '../../../shared/plugins/contributions/plugin-event-contribution'
import type { PluginEventName } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_EVENT_PAYLOAD_SCHEMAS } from '../../../shared/plugins/events/plugin-events'
import {
  createPanelMessageBudget,
  measureStructuredCloneMessage,
  STRUCTURED_CLONE_MAX_DEPTH,
  STRUCTURED_CLONE_MAX_OBJECTS,
  type StructuredCloneRefusal,
  type PanelMessageBudget
} from '../../../shared/plugins/frames/plugin-panel-message-budget'
import {
  PLUGIN_PANEL_POST_MAX_BYTES,
  PLUGIN_PANEL_POST_RATE_LIMIT,
  PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS,
  PLUGIN_PANEL_RESULT_MAX_BYTES,
  type PluginDataArea,
  type PluginPanelCaller,
  type PluginPanelPush,
  type PluginWorkerPanelPost
} from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { normalizePluginErrorCode } from '../../../shared/plugins/frames/plugin-protocol'
import type { PluginJsonValue } from '../../../shared/plugins/workers/plugin-host-api'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { errorMessage } from '../../../shared/errors/error-message'

const PLUGIN_JSON_VALUE = lazyZodSchema(() => z.json())
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { startPluginWorkspaceRead } from '../runtime/plugin-runtime-binding'
import {
  pluginFrameEventPayload,
  pluginFrameWorkspaceContext
} from '../workers/host-api/plugin-workspace-projection'

type PushChannel = {
  pluginKey: string
  deliver: (push: PluginPanelPush) => void
}

export type PluginPanelBridgeDependencies = {
  findApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  grantedCapabilities: (pluginKey: string) => readonly PluginCapabilityKind[] | null
  ensureWorker: (plugin: ValidDiscoveredPlugin) => Promise<PluginWorkerHandle>
  runningWorker: (pluginKey: string) => PluginWorkerHandle | null
  log: (pluginKey: string) => (line: string) => void
  /** For replaying the current workspace to a panel that subscribes to `workspace.changed`. */
  runtimeDelegate?: () => PluginRuntimeDelegate | null
  now?: () => number
}

export type PluginPanelRequest = {
  pluginKey: string
  caller: PluginPanelCaller
  name: string
  input: unknown
  timeoutMs?: number
  /** Replaces the panel session's lifetime for callers that are not an open panel. */
  signal?: AbortSignal
}

/**
 * A plugin's open panels and its own worker. Requests go panel → worker and back; pushes (worker
 * posts, events, data changes) go to the panels whose renderer opened a channel. One open panel is
 * one session: its id names it to the worker, and closing it aborts its requests.
 */
export class PluginPanelBridge {
  private readonly channels = new Map<string, PushChannel>()
  private readonly lifetimes = new Map<string, AbortController>()
  private readonly postBudgets = new Map<string, PanelMessageBudget>()
  // By panel, not channel: a frame may subscribe before its renderer opens the channel.
  private readonly subscriptions = new Map<string, Set<PluginEventName>>()
  // A watcher can still be reading an older host after a new subscriber gets its snapshot.
  private readonly workspaceReads = new Map<string, { order: number; pending: boolean }>()

  constructor(private readonly deps: PluginPanelBridgeDependencies) {}

  /** A renderer listens to one open panel; the returned function stops it. */
  open(caller: PluginPanelCaller, pluginKey: string, deliver: PushChannel['deliver']): () => void {
    const channel: PushChannel = { pluginKey, deliver }
    this.channels.set(caller.id, channel)
    void this.replayWorkspace(caller.id)
    return () => {
      if (this.channels.get(caller.id) === channel) {
        this.channels.delete(caller.id)
      }
    }
  }

  /** The session ended: its channel goes and its in-flight requests see `signal` abort. */
  close(panelId: string): void {
    this.channels.delete(panelId)
    this.subscriptions.delete(panelId)
    this.workspaceReads.delete(panelId)
    this.lifetimes.get(panelId)?.abort()
    this.lifetimes.delete(panelId)
  }

  subscribe(pluginKey: string, panelId: string, event: PluginEventName): void {
    if (!pluginEventCapabilityGranted(event, this.deps.grantedCapabilities(pluginKey))) {
      const required = PLUGIN_EVENT_CAPABILITY[event]
      throw new PluginHostCallError(
        'capability_denied',
        required ? `plugin does not have the "${required}" capability` : 'plugin is not approved'
      )
    }
    const events = this.subscriptions.get(panelId) ?? new Set<PluginEventName>()
    events.add(event)
    this.subscriptions.set(panelId, events)
    // Why: a panel that subscribes after the last change (or before Orca focused a workspace)
    // would otherwise show nothing until the next one.
    if (event === 'workspace.changed') {
      this.workspaceReads.set(panelId, { order: 0, pending: true })
      void this.replayWorkspace(panelId)
    }
  }

  private async replayWorkspace(panelId: string): Promise<void> {
    const channel = this.channels.get(panelId)
    const replay = this.workspaceReads.get(panelId)
    const delegate = this.deps.runtimeDelegate?.()
    if (!channel || !replay?.pending || !delegate) {
      return
    }
    const { order, snapshot } = startPluginWorkspaceRead(delegate)
    replay.order = order
    const { context } = (await snapshot).change
    if (this.channels.get(panelId) !== channel || this.workspaceReads.get(panelId) !== replay) {
      return
    }
    replay.pending = false
    const event = 'workspace.changed'
    if (
      this.subscriptions.get(panelId)?.has(event) &&
      pluginEventCapabilityGranted(event, this.deps.grantedCapabilities(channel.pluginKey))
    ) {
      const payload = { context: pluginFrameWorkspaceContext(context) }
      channel.deliver({ kind: 'event', event, payload })
    }
  }

  /** Whether an open panel subscribed to `event`. */
  hasSubscribers(event: PluginEventName): boolean {
    return [...this.channels.keys()].some((panelId) => this.subscriptions.get(panelId)?.has(event))
  }

  async request(request: PluginPanelRequest): Promise<PluginJsonValue> {
    const plugin = this.deps.findApprovedPlugin(request.pluginKey)
    if (!plugin?.manifest.main) {
      throw new PluginHostCallError('unavailable', 'this plugin has no worker to answer requests')
    }
    let worker: PluginWorkerHandle
    try {
      worker = await this.deps.ensureWorker(plugin)
    } catch (error) {
      throw new PluginHostCallError('unavailable', errorMessage(error))
    }
    let output: unknown
    try {
      output = await worker.requestFromPanel({
        name: request.name,
        input: request.input,
        panel: request.caller,
        timeoutMs: request.timeoutMs ?? PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS,
        signal: request.signal ?? this.lifetime(request.caller.id).signal
      })
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : null
      throw new PluginHostCallError(normalizePluginErrorCode(code), errorMessage(error))
    }
    const answer = measureStructuredCloneMessage(output ?? null, PLUGIN_PANEL_RESULT_MAX_BYTES)
    if (answer.refusal) {
      const reason = panelRefusalReason(answer.refusal)
      const message = reason
        ? `${request.name} answer ${reason}`
        : `${request.name} answered with more than ${PLUGIN_PANEL_RESULT_MAX_BYTES / 1024 / 1024} MiB`
      throw new PluginHostCallError('too_large', message)
    }
    const json = PLUGIN_JSON_VALUE.safeParse(output ?? null)
    if (!json.success) {
      throw new PluginHostCallError(
        'action_failed',
        `${request.name} answered with a non-JSON value`
      )
    }
    return json.data
  }

  /** `orca.panels.post`: dropped (and logged) past the plugin's size and rate budget. */
  onWorkerPost(pluginKey: string, post: PluginWorkerPanelPost): void {
    const budget = this.postBudget(pluginKey)
    const size = measureStructuredCloneMessage(post.payload ?? null, PLUGIN_PANEL_POST_MAX_BYTES)
    const refusal = budget.admit(this.deps.now?.() ?? Date.now(), size.bytes)
    if (refusal) {
      const reason =
        refusal === 'rate_limited'
          ? 'too many posts'
          : `payload ${panelRefusalReason(size.refusal) ?? `over ${PLUGIN_PANEL_POST_MAX_BYTES / 1024} KiB`}`
      this.deps.log(pluginKey)(`orca.panels.post("${post.event}") dropped: ${reason}`)
      return
    }
    const push: PluginPanelPush = {
      kind: 'message',
      event: post.event,
      payload: post.payload ?? null
    }
    for (const [panelId, channel] of this.channels) {
      if (channel.pluginKey === pluginKey && (post.panel === undefined || post.panel === panelId)) {
        channel.deliver(push)
      }
    }
  }

  /** A projected workspace or agent event, to panels that subscribed and may read its domain. */
  /** Returns how many open panels heard it; `pluginKey` limits it to one plugin's panels. */
  publishEvent(
    event: PluginEventName,
    raw: unknown,
    source?: { pluginKey: string } | { workspaceRead: number }
  ): number {
    // Why: payloads are bounded projections, so a malformed one never reaches a panel.
    const projected = PLUGIN_EVENT_PAYLOAD_SCHEMAS[event].safeParse(raw)
    if (!projected.success) {
      return 0
    }
    const payload = pluginFrameEventPayload(event, projected.data)
    const only = source && 'pluginKey' in source ? source : undefined
    let delivered = 0
    for (const [panelId, channel] of this.channels) {
      if (
        (!only || channel.pluginKey === only.pluginKey) &&
        this.subscriptions.get(panelId)?.has(event) === true &&
        this.deps.findApprovedPlugin(channel.pluginKey) &&
        pluginEventCapabilityGranted(event, this.deps.grantedCapabilities(channel.pluginKey))
      ) {
        if (event === 'workspace.changed' && source && 'workspaceRead' in source) {
          if (source.workspaceRead < (this.workspaceReads.get(panelId)?.order ?? 0)) {
            continue
          }
          this.workspaceReads.set(panelId, { order: source.workspaceRead, pending: false })
        }
        channel.deliver({ kind: 'event', event, payload })
        delivered += 1
      }
    }
    return delivered
  }

  /** Storage or settings changed: open panels and a running worker re-read the key. */
  dataChanged(pluginKey: string, area: PluginDataArea, key: string): void {
    for (const channel of this.channels.values()) {
      if (channel.pluginKey === pluginKey) {
        channel.deliver({ kind: 'changed', area, key })
      }
    }
    this.deps.runningWorker(pluginKey)?.notifyDataChanged({ area, key })
  }

  dispose(): void {
    for (const id of this.lifetimes.keys()) {
      this.close(id)
    }
    this.channels.clear()
    this.workspaceReads.clear()
    this.postBudgets.clear()
  }

  private lifetime(panelId: string): AbortController {
    let controller = this.lifetimes.get(panelId)
    if (!controller) {
      controller = new AbortController()
      this.lifetimes.set(panelId, controller)
    }
    return controller
  }

  private postBudget(pluginKey: string): PanelMessageBudget {
    let budget = this.postBudgets.get(pluginKey)
    if (!budget) {
      budget = createPanelMessageBudget({
        ...PLUGIN_PANEL_POST_RATE_LIMIT,
        maxBytes: PLUGIN_PANEL_POST_MAX_BYTES
      })
      this.postBudgets.set(pluginKey, budget)
    }
    return budget
  }
}

function panelRefusalReason(reason: StructuredCloneRefusal | null): string | null {
  switch (reason) {
    case 'objects':
      return `has more than ${STRUCTURED_CLONE_MAX_OBJECTS.toLocaleString('en-US')} objects`
    case 'depth':
      return `exceeds ${STRUCTURED_CLONE_MAX_DEPTH} levels of nesting`
    case 'unsupported':
      return 'contains an unsupported value'
    case 'bytes':
    case null:
      return null
  }
}
