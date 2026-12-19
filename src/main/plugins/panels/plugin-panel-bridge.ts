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

const PLUGIN_JSON_VALUE = lazyZodSchema(() => z.json())
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { readPluginWorkspaceChange } from '../runtime/plugin-runtime-binding'
import {
  pluginFrameEventPayload,
  pluginFrameWorkspaceContext
} from '../workers/host-api/plugin-workspace-projection'

type PushChannel = {
  pluginKey: string
  deliver: (push: PluginPanelPush) => void
  /** The desktop window's renderer that opened it; absent for a client with no Orca window. */
  webContentsId?: number
}

/** Narrows a publish: to one plugin's panels, and to one window's (null: main's and windowless). */
export type PluginPanelPublishScope = { pluginKey?: string; window?: string | null }

export type PluginPanelBridgeDependencies = {
  findApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  grantedCapabilities: (pluginKey: string) => readonly PluginCapabilityKind[] | null
  ensureWorker: (plugin: ValidDiscoveredPlugin) => Promise<PluginWorkerHandle>
  runningWorker: (pluginKey: string) => PluginWorkerHandle | null
  log: (pluginKey: string) => (line: string) => void
  /** For replaying the current workspace to a panel that subscribes to `workspace.changed`. */
  runtimeDelegate?: () => PluginRuntimeDelegate | null
  /** A workspace replay reached a panel, which the workspace watcher's cache never saw. */
  onWorkspaceReplayed?: () => void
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
  // Subscriptions still owed their current state, delivered once the panel's channel is open.
  private readonly replays = new Map<string, Set<PluginEventName>>()
  // Workspace events delivered to each panel, so a replay that a newer event overtook is dropped.
  private readonly workspaceDeliveries = new Map<string, number>()
  // Workspace replays delivered by window (null is main's), so the watcher re-sends only there.
  private readonly workspaceReplays = new Map<string | null, number>()

  constructor(private readonly deps: PluginPanelBridgeDependencies) {}

  /** A renderer listens to one open panel; the returned function stops it. */
  open(
    caller: PluginPanelCaller,
    pluginKey: string,
    deliver: PushChannel['deliver'],
    webContentsId?: number
  ): () => void {
    const channel: PushChannel = {
      pluginKey,
      deliver,
      ...(webContentsId === undefined ? {} : { webContentsId })
    }
    this.channels.set(caller.id, channel)
    void this.replay(caller.id)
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
    this.replays.delete(panelId)
    this.workspaceDeliveries.delete(panelId)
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
      const owed = this.replays.get(panelId) ?? new Set<PluginEventName>()
      owed.add(event)
      this.replays.set(panelId, owed)
      void this.replay(panelId)
    }
  }

  /** Delivers the current state for each subscription still owed it, once the channel is open. */
  private async replay(panelId: string): Promise<void> {
    const channel = this.channels.get(panelId)
    const owed = this.replays.get(panelId)
    const delegate = this.deps.runtimeDelegate?.()
    if (!channel || !owed || !delegate) {
      return
    }
    this.replays.delete(panelId)
    for (const event of owed) {
      const window = this.windowOf(channel)
      const delivered = this.workspaceDeliveries.get(panelId) ?? 0
      const { context } = (await readPluginWorkspaceChange(delegate, window ?? undefined)).change
      const payload = { context: pluginFrameWorkspaceContext(context) }
      if (
        // Why: a newer workspace event that reached the panel while this read waited is fresher.
        (this.workspaceDeliveries.get(panelId) ?? 0) === delivered &&
        this.channels.get(panelId) === channel &&
        this.subscriptions.get(panelId)?.has(event) &&
        pluginEventCapabilityGranted(event, this.deps.grantedCapabilities(channel.pluginKey))
      ) {
        channel.deliver({ kind: 'event', event, payload })
        this.workspaceReplays.set(window, (this.workspaceReplays.get(window) ?? 0) + 1)
        this.deps.onWorkspaceReplayed?.()
      }
    }
  }

  /** Whether an open panel subscribed to `event`. */
  hasSubscribers(event: PluginEventName): boolean {
    return [...this.channels.keys()].some((panelId) => this.subscriptions.get(panelId)?.has(event))
  }

  /** The secondary windows drawing an open panel subscribed to `event`. */
  listeningWindows(event: PluginEventName): ReadonlySet<string> {
    const windows = new Set<string>()
    for (const [panelId, channel] of this.channels) {
      const window = this.subscriptions.get(panelId)?.has(event) ? this.windowOf(channel) : null
      if (window) {
        windows.add(window)
      }
    }
    return windows
  }

  /** The secondary window a panel's channel draws in; null keeps the main session's focus. */
  private windowOf(channel: PushChannel): string | null {
    const { webContentsId } = channel
    return webContentsId === undefined
      ? null
      : (this.deps.runtimeDelegate?.()?.frameWindowOf?.(webContentsId) ?? null)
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
      throw new PluginHostCallError('unavailable', errorText(error))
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
      throw new PluginHostCallError(normalizePluginErrorCode(code), errorText(error))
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
  /** Returns how many open panels heard it; `only` limits it to one plugin's or window's panels. */
  publishEvent(event: PluginEventName, raw: unknown, only?: PluginPanelPublishScope): number {
    // Why: payloads are bounded projections, so a malformed one never reaches a panel.
    const projected = PLUGIN_EVENT_PAYLOAD_SCHEMAS[event].safeParse(raw)
    if (!projected.success) {
      return 0
    }
    const payload = pluginFrameEventPayload(event, projected.data)
    let delivered = 0
    for (const [panelId, channel] of this.channels) {
      if (
        (only?.pluginKey === undefined || channel.pluginKey === only.pluginKey) &&
        (only?.window === undefined || this.windowOf(channel) === only.window) &&
        this.subscriptions.get(panelId)?.has(event) === true &&
        this.deps.findApprovedPlugin(channel.pluginKey) &&
        pluginEventCapabilityGranted(event, this.deps.grantedCapabilities(channel.pluginKey))
      ) {
        channel.deliver({ kind: 'event', event, payload })
        if (event === 'workspace.changed') {
          this.workspaceDeliveries.set(panelId, (this.workspaceDeliveries.get(panelId) ?? 0) + 1)
        }
        delivered += 1
      }
    }
    return delivered
  }

  /** How many replays of `event` reached panels in `window` (null is main's); only
   *  `workspace.changed` is replayed. */
  replayCount(event: PluginEventName, window: string | null): number {
    return event === 'workspace.changed' ? (this.workspaceReplays.get(window) ?? 0) : 0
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
