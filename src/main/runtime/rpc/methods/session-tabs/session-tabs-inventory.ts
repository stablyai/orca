import { projectSessionTabsForInventoryStream } from './session-tabs-client-projection'
export { projectSessionTabsForClient } from './session-tabs-client-projection'
import {
  collectSessionTabsInventory,
  clientUnderstandsAuthoritativeInventory
} from './session-tabs-inventory-collection'
export { listSessionTabsInventory } from './session-tabs-inventory-collection'
import { isDeepStrictEqual } from 'node:util'
import '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RpcContext } from '../../core'
import type { MobileSessionTabSubscription } from '../../../construction/runtime-identity-state'
import { createSessionTabsStreamDelta } from './session-tabs-sender-delta'
import { prepareStructuredTabsIfSupported } from './structured-session-tab-restore'
import { createSessionTabsTabDeltaEncoder } from '../../../../../shared/remote-runtime/session-graph/session-tabs-tab-delta'
import {
  createSessionTabsInventoryCoalescer,
  type SessionTabsInventoryChange as SessionTabsChange
} from './session-tabs-inventory-coalescer'
import { createSessionTabsCensusBuffer } from './session-tabs-inventory-census-buffer'
import {
  buildPublishedWorktreeMeta,
  matchesPublishedChatScopeMeta,
  withoutNavigationIntent,
  withoutSnapshotVersion,
  type PublishedWorktreeMeta
} from './session-tabs-inventory-dedupe'

const MAX_CENSUS_COLLECTION_ATTEMPTS = 3

export async function subscribeSessionTabsInventory(
  context: RpcContext,
  emit: (result: unknown) => void,
  scope?: MobileSessionTabSubscription['scope']
): Promise<void> {
  const { runtime, connectionId, requestId, pairedDeviceId } = context
  if (context.signal?.aborted) {
    throw new Error('client_disconnected')
  }
  const cleanupPrefix = `session.tabs:${connectionId ?? 'local'}:*`
  const subscriptionId = requestId ? `${cleanupPrefix}:${requestId}` : cleanupPrefix
  const observation = Symbol('session-tabs-stream')
  const inventoryController = new AbortController()
  // For the stream's whole life, not just the census: a desktop unsubscribe arrives as this abort.
  const onTransportAbort = (): void => runtime.cleanupSubscription(subscriptionId)
  context.signal?.addEventListener('abort', onTransportAbort, { once: true })
  let initialized = false
  let closed = false
  const censusBuffer = createSessionTabsCensusBuffer()
  const publishedContentByWorktree = new Map<string, Omit<SessionTabsChange, 'snapshotVersion'>>()
  const publishedMetaByWorktree = new Map<string, PublishedWorktreeMeta>()
  const deliveredChangeSequenceByWorktree = new Map<string, number>()
  let censusChangeSequence: number | undefined
  const withProofDelta = createSessionTabsStreamDelta(context.clientCapabilities)
  const tabDelta = createSessionTabsTabDeltaEncoder(context.clientCapabilities)
  const canonicalSnapshotsByWorktree = new Map<string, SessionTabsChange>()
  const projectChange = (snapshot: SessionTabsChange): SessionTabsChange =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection rewrites only tabs and groups; the change fields it was handed pass through.
    projectSessionTabsForInventoryStream(
      snapshot,
      context.clientKind,
      context.capabilitySource?.current ?? context.clientCapabilities,
      context.runtime,
      scope
    ) as SessionTabsChange
  const emitChange = (projected: SessionTabsChange): void => {
    if (closed) {
      return
    }
    emit({ type: 'updated', ...tabDelta.update(withProofDelta(projected)) })
    if (!closed && scope !== 'agent-sessions') {
      runtime.observeClientHostedPageSnapshots?.(
        [
          projected.removed ? { ...projected, clientHostedPagesUnreconciled: undefined } : projected
        ],
        pairedDeviceId,
        observation
      )
    }
  }
  const publishChange = (
    snapshot: SessionTabsChange,
    changeSequence: number,
    delivery?: 'reconciliation'
  ): boolean => {
    const { navigationIntent: _intent, ...canonical } = snapshot
    if (snapshot.removed) {
      canonicalSnapshotsByWorktree.delete(snapshot.worktree)
    } else {
      canonicalSnapshotsByWorktree.set(snapshot.worktree, canonical)
    }
    const rev = runtime.getMobileSessionTabsContentRevision?.(snapshot.worktree, scope)
    const publishedMeta = publishedMetaByWorktree.get(snapshot.worktree)
    if (
      scope === 'agent-sessions' &&
      context.clientKind !== 'mobile' &&
      delivery !== 'reconciliation' &&
      snapshot.navigationIntent === undefined &&
      snapshot.removed !== true &&
      matchesPublishedChatScopeMeta(publishedMeta, snapshot, rev)
    ) {
      deliveredChangeSequenceByWorktree.set(snapshot.worktree, changeSequence)
      return false
    }
    const projected = projectChange(snapshot)
    const state = withoutNavigationIntent(projected)
    const content = withoutSnapshotVersion(state)
    const published = publishedContentByWorktree.get(snapshot.worktree)
    const contentRevisionChanged =
      rev !== undefined && publishedMeta !== undefined && publishedMeta.contentRevision !== rev
    if (
      !contentRevisionChanged &&
      delivery !== 'reconciliation' &&
      projected.navigationIntent === undefined &&
      isDeepStrictEqual(published, content)
    ) {
      deliveredChangeSequenceByWorktree.set(snapshot.worktree, changeSequence)
      return false
    }
    emitChange(projected)
    if (closed) {
      return false
    }
    if (projected.removed === true) {
      publishedContentByWorktree.delete(snapshot.worktree)
      publishedMetaByWorktree.delete(snapshot.worktree)
      deliveredChangeSequenceByWorktree.delete(snapshot.worktree)
    } else {
      publishedContentByWorktree.set(snapshot.worktree, content)
      if (rev !== undefined) {
        publishedMetaByWorktree.set(snapshot.worktree, buildPublishedWorktreeMeta(snapshot, rev))
      }
      deliveredChangeSequenceByWorktree.set(snapshot.worktree, changeSequence)
    }
    return true
  }
  const coalescer = createSessionTabsInventoryCoalescer({
    isClosed: () => closed,
    publish: publishChange
  })
  const unsubscribe = runtime.onMobileSessionTabsChanged(
    (runtimeSnapshot, changeSequence, delivery) => {
      if (closed) {
        return
      }
      const snapshot = runtimeSnapshot as SessionTabsChange
      if (!initialized) {
        censusBuffer.add(snapshot, changeSequence)
        return
      }
      if (
        changeSequence <= (censusChangeSequence ?? 0) ||
        changeSequence <= (deliveredChangeSequenceByWorktree.get(snapshot.worktree) ?? 0)
      ) {
        return
      }
      coalescer.enqueue(snapshot, changeSequence, delivery)
    },
    pairedDeviceId,
    context.clientKind,
    {
      observation: 'caller',
      acceptsWorktree: () => !closed,
      scope,
      readsChatStatus: context.clientKind === 'mobile'
    }
  )
  const stopCapabilities = context.capabilitySource?.observe(() => {
    if (!initialized || closed) {
      return
    }
    coalescer.flushAll()
    for (const snapshot of canonicalSnapshotsByWorktree.values()) {
      if (closed) {
        return
      }
      const projected = projectChange(snapshot)
      const content = withoutSnapshotVersion(projected)
      if (isDeepStrictEqual(publishedContentByWorktree.get(snapshot.worktree), content)) {
        continue
      }
      emitChange(projected)
      if (closed) {
        return
      }
      publishedContentByWorktree.set(snapshot.worktree, content)
    }
  })
  runtime.registerSubscriptionCleanup(
    subscriptionId,
    () => {
      if (closed) {
        return
      }
      closed = true
      coalescer.dispose()
      context.signal?.removeEventListener('abort', onTransportAbort)
      inventoryController.abort()
      unsubscribe()
      runtime.forgetClientHostedPageObservation?.(pairedDeviceId, observation)
      stopCapabilities?.()
      canonicalSnapshotsByWorktree.clear()
      censusBuffer.clear()
      publishedContentByWorktree.clear()
      publishedMetaByWorktree.clear()
      deliveredChangeSequenceByWorktree.clear()
      if (initialized) {
        emit({ type: 'end' })
      }
    },
    connectionId
  )
  if (closed) {
    return
  }
  let collected: Awaited<ReturnType<typeof collectSessionTabsInventory>> | undefined
  try {
    const restoring = prepareStructuredTabsIfSupported(context)
    if (restoring) {
      await restoring
      if (closed) {
        return
      }
    }
    for (let attempt = 1; !collected; attempt += 1) {
      censusBuffer.resetInvalidation()
      const candidate = await collectSessionTabsInventory(
        { ...context, signal: inventoryController.signal },
        true
      )
      if (closed) {
        return
      }
      if (censusBuffer.isInvalidated()) {
        censusBuffer.clear()
        if (attempt === MAX_CENSUS_COLLECTION_ATTEMPTS) {
          throw new Error('session_tabs_inventory_unstable')
        }
      } else {
        collected = candidate
      }
    }
  } catch (error) {
    runtime.cleanupSubscription(subscriptionId)
    throw error
  }
  if (closed) {
    return
  }
  const { inventory, changeSequence } = collected
  censusChangeSequence = changeSequence
  const projectedSnapshots = inventory.snapshots.map(projectChange)
  emit({
    type: 'snapshots',
    ...(inventory.authoritative && clientUnderstandsAuthoritativeInventory(context)
      ? { authoritative: true as const }
      : {}),
    snapshots: projectedSnapshots.map((snapshot) => tabDelta.full(withProofDelta(snapshot)))
  })
  if (closed) {
    return
  }
  if (scope !== 'agent-sessions') {
    runtime.observeClientHostedPageSnapshots?.(projectedSnapshots, pairedDeviceId, observation)
  }
  for (let index = 0; index < inventory.snapshots.length; index += 1) {
    const snapshot = inventory.snapshots[index]
    const projected = projectedSnapshots[index]
    const canonical = withoutNavigationIntent(snapshot)
    canonicalSnapshotsByWorktree.set(snapshot.worktree, canonical)
    publishedContentByWorktree.set(
      snapshot.worktree,
      withoutSnapshotVersion(withoutNavigationIntent(projected))
    )
    const rev = runtime.getMobileSessionTabsContentRevision?.(snapshot.worktree, scope)
    if (rev !== undefined) {
      publishedMetaByWorktree.set(snapshot.worktree, buildPublishedWorktreeMeta(snapshot, rev))
    }
  }
  for (const buffered of censusBuffer.takeSortedAfter(changeSequence)) {
    if (closed) {
      break
    }
    publishChange(buffered.snapshot, buffered.changeSequence)
  }
  if (closed) {
    return
  }
  initialized = true
}
