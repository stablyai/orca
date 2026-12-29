import {
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged,
  isRuntimeEnvironmentContinuationPending,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import '@/store/slices/runtime-status/create-runtime-status-slice'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  createStructuredSessionSelectionController,
  type StructuredSessionSelectionController
} from '../../../../../shared/agent-session/options/selection/structured-agent-session-selection-operations'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { enqueueSessionOptionSettingsWrite } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import { getStructuredLaunchStateBySessionId } from '../launch/structured-agent-session-launch-state-store'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

type SelectionCatalogState = { runtimeEnvironmentCatalogHydrated: boolean }
type SelectionCatalogStore = {
  read: () => SelectionCatalogState
  subscribe: (listener: (state: SelectionCatalogState) => void) => () => void
}
let catalogStore: SelectionCatalogStore | undefined

// Cleanup imports from store slices must not construct the app store.
export function registerStructuredSelectionCatalogStore(store: SelectionCatalogStore): () => void {
  const previous = catalogStore
  catalogStore = store
  return () => {
    catalogStore = previous
  }
}

export function structuredSessionSelectionAuthority(target: RuntimeClientTarget): string {
  return target.kind === 'local'
    ? 'local'
    : JSON.stringify([
        getRuntimeEnvironmentRevision(target.environmentId),
        getRuntimeEnvironmentConnectionGeneration(target.environmentId)
      ])
}
type SelectionRequestOptions = { expectedEnvironmentPairingRevision?: number }
type SessionSelectionController = StructuredSessionSelectionController & {
  isCurrent(): boolean
  request<T>(perform: (options: SelectionRequestOptions) => Promise<T>): Promise<T>
}
const controllers = new Map<
  string,
  {
    sessionId: string
    host: string
    controller: SessionSelectionController
    originalRevision: () => number | undefined
    release: () => void
  }
>()
const keysBySession = new Map<string, Set<string>>()
const keysByHost = new Map<string, Set<string>>()

function addIndexKey(index: Map<string, Set<string>>, bucket: string, key: string): void {
  let keys = index.get(bucket)
  if (!keys) {
    keys = new Set()
    index.set(bucket, keys)
  }
  keys.add(key)
}

function deleteIndexKey(index: Map<string, Set<string>>, bucket: string, key: string): void {
  const keys = index.get(bucket)
  if (!keys) {
    return
  }
  keys.delete(key)
  if (keys.size === 0) {
    index.delete(bucket)
  }
}

function selectionKey(target: RuntimeClientTarget, sessionId: string, agent: AgentType): string {
  return JSON.stringify([
    target.kind === 'local' ? 'local' : target.environmentId,
    sessionId,
    agent
  ])
}

/** Launch and attached views share the same sender on the execution host's logical chat. */
export function structuredSessionSelectionController(
  target: RuntimeClientTarget,
  sessionId: string,
  agent: AgentType
) {
  const host = target.kind === 'local' ? 'local' : target.environmentId
  const key = selectionKey(target, sessionId, agent)
  const existing = controllers.get(key)
  if (existing) {
    return existing.controller
  }
  const store = target.kind === 'environment' ? catalogStore : undefined
  if (target.kind === 'environment' && !store) {
    throw new Error('Selection catalog store must be registered before remote acquisition.')
  }
  let originalRevision =
    target.kind === 'environment' ? getRuntimeEnvironmentRevision(target.environmentId) : undefined
  const isCurrent = () => controllers.get(key)?.controller === controller
  const controller: SessionSelectionController = {
    ...createStructuredSessionSelectionController((picks) => {
      const session = getStructuredAgentSessionStatusFeed(target).getSnapshot().get(sessionId)
      // Bot home chats send their choices to the bot. A launch can settle before its first status.
      const copyId =
        session?.agentCopy ??
        getStructuredLaunchStateBySessionId(sessionId)?.intent.params.agentCopy
      if (!session?.keepRunningOnClose && agentCopyForAgent(copyId, agent)) {
        return
      }
      void controller
        .request((options) => {
          const mutation = { type: 'apply-picks', agent, picks, sessionId } as const
          return options.expectedEnvironmentPairingRevision === undefined
            ? enqueueSessionOptionSettingsWrite(target, mutation)
            : enqueueSessionOptionSettingsWrite(target, mutation, options)
        })
        .catch(() => undefined)
    }, isCurrent),
    isCurrent,
    async request(perform) {
      if (!isCurrent()) {
        throw new Error('Conversation selection owner retired.')
      }
      // An absent original pairing cannot confer authority over a later registration.
      if (target.kind === 'environment' && originalRevision === undefined) {
        throw new Error('Conversation host pairing unavailable.')
      }
      const result = await perform(
        originalRevision === undefined
          ? {}
          : {
              expectedEnvironmentPairingRevision: resolveContinuedRuntimeEnvironmentRevision(
                host,
                originalRevision
              )
            }
      )
      if (!isCurrent()) {
        throw new Error('Conversation selection owner retired.')
      }
      return result
    }
  }
  let release = () => {}
  controllers.set(key, {
    sessionId,
    host,
    controller,
    originalRevision: () => originalRevision,
    release: () => release()
  })
  addIndexKey(keysBySession, sessionId, key)
  addIndexKey(keysByHost, host, key)
  if (store && !store.read().runtimeEnvironmentCatalogHydrated) {
    release = store.subscribe((state) => {
      if (state.runtimeEnvironmentCatalogHydrated) {
        originalRevision = getRuntimeEnvironmentRevision(host)
        release()
      }
    })
  }
  return controller
}

function endSelection(key: string): void {
  const entry = controllers.get(key)
  if (entry) {
    controllers.delete(key)
    deleteIndexKey(keysBySession, entry.sessionId, key)
    deleteIndexKey(keysByHost, entry.host, key)
    entry.release()
    entry.controller.abandon()
  }
}

/** Disposes a removed chat's controller and deletes it from the registry. */
export function disposeStructuredSessionSelection(
  target: RuntimeClientTarget,
  sessionId: string,
  agent: AgentType
): void {
  endSelection(selectionKey(target, sessionId, agent))
}

/** Closing/purging a chat explicitly ends its transient operations, including ambiguous writes. */
export function forgetStructuredSessionSelection(
  sessionId: string,
  target?: RuntimeClientTarget
): void {
  const keys = keysBySession.get(sessionId)
  if (!keys) {
    return
  }
  const host = target?.kind === 'local' ? 'local' : target?.environmentId
  for (const key of Array.from(keys)) {
    const entry = controllers.get(key)
    if (entry && (host === undefined || entry.host === host)) {
      endSelection(key)
    }
  }
}

const retireHosts = (ids: readonly string[]) => {
  for (const id of ids) {
    const keys = keysByHost.get(id)
    if (!keys) {
      continue
    }
    for (const key of Array.from(keys)) {
      endSelection(key)
    }
  }
}
onRuntimeEnvironmentsRetired(retireHosts)

onRuntimeEnvironmentRevisionsChanged((ids) => {
  for (const id of ids) {
    const keys = keysByHost.get(id)
    if (!keys) {
      continue
    }
    for (const key of Array.from(keys)) {
      const entry = controllers.get(key)
      if (!entry) {
        continue
      }
      const original = entry.originalRevision()
      const continued =
        original === undefined
          ? undefined
          : resolveContinuedRuntimeEnvironmentRevision(entry.host, original)
      if (
        continued !== getRuntimeEnvironmentRevision(entry.host) &&
        !isRuntimeEnvironmentContinuationPending(entry.host, continued)
      ) {
        endSelection(key)
      }
    }
  }
})
