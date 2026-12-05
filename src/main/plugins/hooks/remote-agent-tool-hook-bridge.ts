import { boundRemoteAgentToolPayload } from '../../../shared/agent-hook-listener/tool-events/agent-tool-payload-bounds'
import {
  agentToolAfterHookPayloadSchema,
  agentToolBeforeHookPayloadSchema
} from '../../../shared/plugins/events/plugin-hook-payloads'
import { ORCAD_AGENT_TOOL_HOOK_EVENTS_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { isRemoteAgentToolCallClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { getRuntimeEnvironmentRegistryRoot } from '../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { getRuntimeEnvironmentStatusSnapshots } from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import {
  getRuntimeEnvironmentTransportGeneration,
  onRuntimeEnvironmentTransportGenerationRetired
} from '../../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import { subscribeRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { onRuntimeEnvironmentStatusPublished } from '../../ipc/runtime-environments/status/runtime-environment-status-owner'
import type { PluginService } from '../plugin-service'
import { notifyPluginHook, pluginHookWanted } from './plugin-hook-dispatch'

const HOOK_STREAM_RETRY_MS = 30_000
const MAX_RECENT_EVENTS = 1_024
type Stream = { controller: AbortController; handle?: { close(): void }; ready: boolean }
type Entry = { generation: number; stream?: Stream; retry?: ReturnType<typeof setTimeout> }

export function installRemoteAgentToolHookBridge(
  pluginService: Pick<PluginService, 'onChanged'>
): () => void {
  const entries = new Map<string, Entry>()
  const snapshots = new Map<string, RuntimeHostStatusSnapshot>()
  const ended = new Map<string, number>()
  const recent = new Set<string>()
  let wanted = false

  function dropStream(stream: Stream): void {
    if (!stream.controller.signal.aborted) {
      stream.controller.abort()
      stream.handle?.close()
    }
  }
  function dropEntry(id: string): void {
    const entry = entries.get(id)
    if (!entry) {
      return
    }
    entries.delete(id)
    if (entry.retry) {
      clearTimeout(entry.retry)
    }
    if (entry.stream) {
      dropStream(entry.stream)
    }
  }
  function deliver(value: unknown): void {
    if (!isRemoteAgentToolCallClientEvent(value) || recent.has(value.eventId)) {
      return
    }
    recent.add(value.eventId)
    if (recent.size > MAX_RECENT_EVENTS) {
      const oldest = recent.values().next()
      if (!oldest.done) {
        recent.delete(oldest.value)
      }
    }
    const payload: unknown = value.payload
    if (typeof payload !== 'object' || payload === null || !('input' in payload)) {
      return
    }
    const bounded = boundRemoteAgentToolPayload(payload)
    const name = value.phase === 'before' ? 'agent.tool.before' : 'agent.tool.after'
    const parsed = (
      value.phase === 'before' ? agentToolBeforeHookPayloadSchema : agentToolAfterHookPayloadSchema
    ).safeParse(bounded)
    if (parsed.success && pluginHookWanted(name)) {
      notifyPluginHook(name, parsed.data)
    }
  }
  function reconcile(id: string): void {
    const snapshot = snapshots.get(id)
    const generation = getRuntimeEnvironmentTransportGeneration(id)
    const old = entries.get(id)
    if (old && old.generation !== generation) {
      dropEntry(id)
    }
    if (ended.get(id) !== generation) {
      ended.delete(id)
    }
    if (
      !wanted ||
      !snapshot ||
      snapshot.verification !== 'verified' ||
      snapshot.retired ||
      snapshot.sharedHost ||
      !snapshot.status?.capabilities?.includes(ORCAD_AGENT_TOOL_HOOK_EVENTS_RUNTIME_CAPABILITY) ||
      isRuntimeEnvironmentManuallyDisconnected(id)
    ) {
      dropEntry(id)
      return
    }
    if (ended.get(id) === generation) {
      return
    }
    const entry = entries.get(id) ?? { generation }
    entries.set(id, entry)
    if (entry.stream || entry.retry) {
      return
    }
    const stream: Stream = { controller: new AbortController(), ready: false }
    entry.stream = stream
    const current = () =>
      entries.get(id) === entry &&
      entry.stream === stream &&
      !stream.controller.signal.aborted &&
      getRuntimeEnvironmentTransportGeneration(id) === generation
    const fail = (terminal = false) => {
      if (!current()) {
        return
      }
      entry.stream = undefined
      if (terminal) {
        ended.set(id, generation)
      }
      dropStream(stream)
      if (!terminal) {
        entry.retry = setTimeout(() => {
          entry.retry = undefined
          reconcile(id)
        }, HOOK_STREAM_RETRY_MS)
        entry.retry.unref?.()
      }
    }
    void subscribeRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      id,
      'runtime.clientEvents.subscribe',
      { agentToolHooks: true },
      15_000,
      {
        onEvent: (event) => {
          if (!current()) {
            return
          }
          if (event.type === 'binary') {
            return
          }
          if (event.type !== 'response' || !event.response.ok) {
            fail()
            return
          }
          const result = event.response.result
          if (typeof result === 'object' && result !== null && 'type' in result) {
            if (result.type === 'ready') {
              stream.ready = true
              return
            }
            if (result.type === 'end') {
              fail(!stream.ready)
              return
            }
          }
          deliver(result)
        },
        onClose: () => fail()
      },
      current,
      stream.controller.signal,
      { background: true }
    )
      .then((handle) => {
        if (!current()) {
          handle.close()
        } else {
          stream.handle = handle
        }
      })
      .catch(() => fail())
  }
  function seed(): void {
    for (const snapshot of getRuntimeEnvironmentStatusSnapshots()) {
      snapshots.set(snapshot.environmentId, snapshot)
      reconcile(snapshot.environmentId)
    }
  }
  const stopStatus = onRuntimeEnvironmentStatusPublished((snapshot) => {
    snapshots.set(snapshot.environmentId, snapshot)
    reconcile(snapshot.environmentId)
  })
  const stopGeneration = onRuntimeEnvironmentTransportGenerationRetired((id) => {
    // The old snapshot describes the retired peer; reopen only from a fresh one.
    snapshots.delete(id)
    reconcile(id)
  })
  function updateWanted(): void {
    const next = pluginHookWanted('agent.tool.before') || pluginHookWanted('agent.tool.after')
    if (wanted === next) {
      return
    }
    wanted = next
    if (wanted) {
      seed()
    } else {
      for (const id of entries.keys()) {
        dropEntry(id)
      }
    }
  }
  const stopPlugins = pluginService.onChanged(updateWanted)
  updateWanted()
  return () => {
    stopStatus()
    stopGeneration()
    stopPlugins()
    for (const id of entries.keys()) {
      dropEntry(id)
    }
    recent.clear()
  }
}
