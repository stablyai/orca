import { projectSessionTabsForInventoryStream } from './session-tabs-client-projection'
export { projectSessionTabsForClient } from './session-tabs-client-projection'
import {
  collectSessionTabsInventory,
  clientUnderstandsAuthoritativeInventory
} from './session-tabs-inventory-collection'
export { listSessionTabsInventory } from './session-tabs-inventory-collection'
import { isDeepStrictEqual } from 'node:util'
import type { RpcContext } from '../../core'
import type { MobileSessionTabSubscription } from '../../../construction/mobile-session-tab-subscription'
import { createSessionTabsRetirementProofDelta } from './session-tabs-retirement-proof-delta'
import { createSessionTabsSenderDelta } from './session-tabs-sender-delta'
import { MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES } from '#shared/mobile-bridge/mobile-bridge-frame-bytes'
import { prepareStructuredTabsIfSupported } from './structured-session-tab-restore'
import { openTeammateTabStream } from '../../../../bots/team-share/teammate-workspace-view'
import { createSessionTabsTabDeltaEncoder } from '#shared/remote-runtime/session-graph/session-tabs-tab-delta'
import { createSessionTabsInventoryCoalescer } from './session-tabs-inventory-coalescer'
import type { SessionTabsInventoryChange as SessionTabsChange } from './session-tabs-inventory-coalescer'
import { createSessionTabsCensusBuffer } from './session-tabs-inventory-census-buffer'
import {
  canSkipChatScopeProjection,
  projectionDedupeState,
  recordPublishedWorktreeMeta,
  withoutNavigationIntent,
  type PublishedWorktreeMeta,
  type SessionTabsDedupeState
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
  const onTransportAbort = (): void => runtime.parts.events.subscriptions.cleanup(subscriptionId)
  context.signal?.addEventListener('abort', onTransportAbort, { once: true })
  let initialized = false
  let closed = false
  const censusBuffer = createSessionTabsCensusBuffer()
  const publishedContentByWorktree = new Map<string, SessionTabsDedupeState>()
  const publishedMetaByWorktree = new Map<string, PublishedWorktreeMeta>()
  const deliveredChangeSequenceByWorktree = new Map<string, number>()
  let censusChangeSequence: number | undefined
  const proofDelta = createSessionTabsRetirementProofDelta(context.clientCapabilities)
  const senderDelta = createSessionTabsSenderDelta(
    context.clientKind === 'mobile' ? MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES : undefined
  )
  const tabDelta = createSessionTabsTabDeltaEncoder(context.clientCapabilities)
  const canonicalSnapshotsByWorktree = new Map<string, SessionTabsChange>()
  const captureContentRevision = (snapshot: SessionTabsChange): number | undefined =>
    runtime.parts.tabs.getMobileSessionTabsContentRevision(
      snapshot.worktree,
      snapshot.publicationEpoch,
      snapshot.snapshotVersion,
      scope
    )
  const projectChange = (snapshot: SessionTabsChange): SessionTabsChange =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection rewrites only tabs and groups; the change fields it was handed pass through.
    projectSessionTabsForInventoryStream(
      snapshot,
      context.clientKind,
      context.capabilitySource?.current ?? context.clientCapabilities,
      context.runtime.parts.browser,
      scope
    ) as SessionTabsChange
  const emitChange = (projected: SessionTabsChange): void => {
    if (closed) {
      return
    }
    emit(senderDelta.applyFrame({ type: 'updated', ...tabDelta.update(proofDelta(projected)) }))
    if (!closed && scope !== 'agent-sessions') {
      runtime.parts.tabs.observeClientHostedPageSnapshots(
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
    delivery?: 'reconciliation',
    contentRevision?: number
  ): boolean => {
    const { navigationIntent: _intent, ...canonical } = snapshot
    if (snapshot.removed) {
      canonicalSnapshotsByWorktree.delete(snapshot.worktree)
    } else {
      canonicalSnapshotsByWorktree.set(snapshot.worktree, canonical)
    }
    const publishedMeta = publishedMetaByWorktree.get(snapshot.worktree)
    if (
      canSkipChatScopeProjection(
        scope,
        context.clientKind,
        delivery,
        publishedMeta,
        snapshot,
        contentRevision
      )
    ) {
      deliveredChangeSequenceByWorktree.set(snapshot.worktree, changeSequence)
      return false
    }
    const projected = projectChange(snapshot)
    const content = projectionDedupeState(projected, scope)
    const contentRevisionChanged =
      contentRevision !== undefined &&
      publishedMeta !== undefined &&
      publishedMeta.contentRevision !== contentRevision
    if (
      !contentRevisionChanged &&
      delivery !== 'reconciliation' &&
      projected.navigationIntent === undefined &&
      isDeepStrictEqual(publishedContentByWorktree.get(snapshot.worktree), content)
    ) {
      if (publishedMeta === undefined && snapshot.removed !== true) {
        recordPublishedWorktreeMeta(publishedMetaByWorktree, snapshot, contentRevision)
      }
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
      recordPublishedWorktreeMeta(publishedMetaByWorktree, snapshot, contentRevision)
      deliveredChangeSequenceByWorktree.set(snapshot.worktree, changeSequence)
    }
    return true
  }
  const coalescer = createSessionTabsInventoryCoalescer({
    isClosed: () => closed,
    publish: publishChange
  })
  const teammate = await openTeammateTabStream(context, publishedContentByWorktree)
  const unsubscribe = (teammate ?? runtime.parts.tabs).onMobileSessionTabsChanged(
    (runtimeSnapshot, changeSequence, delivery) => {
      if (closed) {
        return
      }
      const snapshot = runtimeSnapshot as SessionTabsChange
      const contentRevision = captureContentRevision(snapshot)
      if (!initialized) {
        censusBuffer.add(snapshot, changeSequence, contentRevision, delivery)
        return
      }
      if (
        changeSequence <= (censusChangeSequence ?? 0) ||
        changeSequence <= (deliveredChangeSequenceByWorktree.get(snapshot.worktree) ?? 0)
      ) {
        return
      }
      coalescer.enqueue(snapshot, changeSequence, delivery, contentRevision)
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
      const content = projectionDedupeState(projected, scope)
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
  runtime.parts.events.subscriptions.register(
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
      runtime.parts.tabs.forgetClientHostedPageObservation(pairedDeviceId, observation)
      stopCapabilities?.()
      teammate?.dispose()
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
    runtime.parts.events.subscriptions.cleanup(subscriptionId)
    throw error
  }
  if (closed) {
    return
  }
  const { changeSequence } = collected
  const inventory = teammate?.census(collected.inventory) ?? collected.inventory
  censusChangeSequence = changeSequence
  const censusContentRevisions = inventory.snapshots.map(captureContentRevision)
  const projectedSnapshots = inventory.snapshots.map(projectChange)
  emit(
    senderDelta.applyCensus({
      type: 'snapshots',
      ...(inventory.authoritative && clientUnderstandsAuthoritativeInventory(context)
        ? { authoritative: true as const }
        : {}),
      snapshots: projectedSnapshots.map((snapshot) => tabDelta.full(proofDelta(snapshot)))
    })
  )
  if (closed) {
    return
  }
  if (scope !== 'agent-sessions') {
    runtime.parts.tabs.observeClientHostedPageSnapshots(
      projectedSnapshots,
      pairedDeviceId,
      observation
    )
  }
  for (let index = 0; index < inventory.snapshots.length; index += 1) {
    const snapshot = inventory.snapshots[index]
    const projected = projectedSnapshots[index]
    canonicalSnapshotsByWorktree.set(snapshot.worktree, withoutNavigationIntent(snapshot))
    publishedContentByWorktree.set(snapshot.worktree, projectionDedupeState(projected, scope))
    recordPublishedWorktreeMeta(publishedMetaByWorktree, snapshot, censusContentRevisions[index])
  }
  for (const entry of censusBuffer.takeSortedAfter(changeSequence)) {
    if (closed) {
      break
    }
    publishChange(entry.snapshot, entry.changeSequence, entry.delivery, entry.contentRevision)
  }
  if (closed) {
    return
  }
  initialized = true
}
