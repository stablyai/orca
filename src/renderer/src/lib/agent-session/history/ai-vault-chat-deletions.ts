import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { deletedChatSessionIds } from '#shared/agent-session/chat-deletion/orca-chat-delete'
import {
  normalizeExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  onRuntimeEnvironmentRevisionsPublished,
  onRuntimeEnvironmentsRetired,
  previousRuntimeEnvironmentRevisions
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { readBrowserClientHostId } from '@/runtime/browser/client-hosting/browser-client-host-identity'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

export type DeletedChat = {
  hostId: ExecutionHostId
  sessionId: string
  pairingRevision?: number
  previousPairings?: readonly number[]
  deletedSessionIds?: readonly string[]
}

/** Keep the host and proven pairings fixed while saved lists and in-flight reads settle. */
export function matchDeletedChat(
  chat: DeletedChat,
  historyRowId?: string
): (session: AiVaultSession) => boolean {
  const ids = new Set(chat.deletedSessionIds ?? [chat.sessionId])
  const pairings = new Set(chat.previousPairings)
  if (chat.pairingRevision !== undefined) {
    pairings.add(chat.pairingRevision)
  }
  return (session) =>
    session.executionHostId === chat.hostId &&
    (chat.hostId === 'local' ||
      (session.hostPairingRevision !== undefined && pairings.has(session.hostPairingRevision))) &&
    (session.structuredSession
      ? ids.has(session.structuredSession.sessionId)
      : historyRowId !== undefined && session.id === historyRowId)
}

/** A window opened after the rotation may know only the newest pairing. */
function includeKnownChatPairings(chat: DeletedChat): DeletedChat {
  if (chat.pairingRevision === undefined) {
    return chat
  }
  const host = parseRoutableExecutionHostId(chat.hostId)
  if (host?.kind !== 'runtime') {
    return chat
  }
  const previous = previousRuntimeEnvironmentRevisions(
    pairingEnvironmentId(host.environmentId),
    chat.pairingRevision,
    chat.previousPairings
  )
  if (!previous) {
    return chat
  }
  return {
    ...chat,
    previousPairings: [...previous, ...(chat.previousPairings ?? [])]
  }
}

function deletionScope(): string | null {
  // Main stamps the profile directory's host ID into each window before the store loads.
  const hostId = readBrowserClientHostId()
  return hostId ? `desktop:${hostId}` : useAppStore.getState().activeOrcaProfileId
}

type RetainedDeletion = {
  chat: DeletedChat
  revisions: Set<number>
  historyRowId?: string
}

type ApplyDeletion = (historyRowId: string | undefined, chat: DeletedChat, persist: boolean) => void

function followPairings(
  profile: string,
  delivered: Map<string, RetainedDeletion>,
  onDelete: ApplyDeletion,
  send: (chat: DeletedChat, options: { forwardedId: string }) => void
) {
  const stopRetired = onRuntimeEnvironmentsRetired((ids) => {
    for (const [id, { chat }] of delivered) {
      const host = parseRoutableExecutionHostId(chat.hostId)
      if (host?.kind === 'runtime' && ids.includes(pairingEnvironmentId(host.environmentId))) {
        delivered.delete(id)
      }
    }
  })
  const stopPublished = onRuntimeEnvironmentRevisionsPublished(() => {
    if (!delivered.size || deletionScope() !== profile) {
      return
    }
    for (const [id, { chat, revisions, historyRowId }] of delivered) {
      const host = parseRoutableExecutionHostId(chat.hostId)
      if (host?.kind !== 'runtime' || chat.pairingRevision === undefined) {
        continue
      }
      const prior = [...revisions].filter((value) => value !== chat.pairingRevision)
      const added = previousRuntimeEnvironmentRevisions(
        pairingEnvironmentId(host.environmentId),
        chat.pairingRevision,
        prior
      )
      if (!added?.length) {
        continue
      }
      // Don't remove a chat recreated on a pairing that already received the deletion.
      for (const revision of added) {
        revisions.add(revision)
      }
      onDelete(
        historyRowId,
        { ...chat, pairingRevision: added[0], previousPairings: added.slice(1) },
        true
      )
      send({ ...chat, previousPairings: [...prior, ...added] }, { forwardedId: id })
    }
  })
  return () => {
    stopRetired()
    stopPublished()
  }
}

// A status removal also happens on tab close. Only relay a confirmed chat
// deletion to sibling desktop windows, without a transcript path or title.
export function chatDeletionChannel(onDelete: ApplyDeletion) {
  let current: { profile: string; channel: BroadcastChannel } | undefined
  let stopWaiting: (() => void) | undefined
  // Other windows may know an earlier link in the chain. Apply each revision
  // only once per deletion, even if several windows supply the same link.
  // Only the initiating window knows the original transcript row. Keep it
  // local so a sibling can supply pairing evidence without receiving a path.
  const delivered = new Map<string, RetainedDeletion>()
  let stopRevisions: (() => void) | undefined
  function record(
    id: string,
    chat: DeletedChat,
    revision: number,
    prior: readonly number[] = [],
    historyRowId?: string
  ) {
    const event = delivered.get(id) ?? { chat, revisions: new Set<number>(), historyRowId }
    if (
      event.chat.hostId !== chat.hostId ||
      event.chat.sessionId !== chat.sessionId ||
      event.chat.pairingRevision !== revision
    ) {
      return { added: [], historyRowId: undefined }
    }
    const known = event.revisions
    const added = [revision, ...prior].filter((value) => !known.has(value))
    for (const value of added) {
      known.add(value)
    }
    delivered.set(id, event)
    if (delivered.size > 128) {
      const oldest = delivered.keys().next()
      if (!oldest.done) {
        delivered.delete(oldest.value)
      }
    }
    return { added, historyRowId: event.historyRowId }
  }
  function close(): void {
    stopRevisions?.()
    stopRevisions = undefined
    stopWaiting?.()
    stopWaiting = undefined
    current?.channel.close()
    delivered.clear()
    current = undefined
  }
  function listen(): BroadcastChannel | undefined {
    if (typeof BroadcastChannel === 'undefined' || isWebClientLocation()) {
      return undefined
    }
    const profile = deletionScope()
    if (current?.profile === profile) {
      return current?.channel
    }
    close()
    if (!profile) {
      // Older preload bridges only provide the profile through the store.
      stopWaiting ??= subscribeAppStoreKeys(['activeOrcaProfileId'], () => {
        if (useAppStore.getState().activeOrcaProfileId) {
          stopWaiting?.()
          stopWaiting = undefined
          listen()
        }
      })
      return undefined
    }
    try {
      const channel = new BroadcastChannel(`orca:history-chat-deleted:${profile}`)
      if ('unref' in channel && typeof channel.unref === 'function') {
        channel.unref()
      }
      channel.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (
          deletionScope() !== profile ||
          !data ||
          typeof data !== 'object' ||
          !('hostId' in data) ||
          !('sessionId' in data)
        ) {
          return
        }
        const { hostId, sessionId } = data
        const pairingRevision = 'pairingRevision' in data ? data.pairingRevision : undefined
        const id = typeof hostId === 'string' && normalizeExecutionHostId(hostId)
        if (!id || !sessionId || typeof sessionId !== 'string') {
          return
        }
        const chat = {
          hostId: id,
          sessionId,
          deletedSessionIds: deletedChatSessionIds(sessionId, data)
        }
        if (id === 'local') {
          if (pairingRevision === undefined) {
            onDelete(undefined, chat, false)
          }
        } else if (typeof pairingRevision === 'number' && Number.isSafeInteger(pairingRevision)) {
          const previous = 'previousPairings' in data ? data.previousPairings : undefined
          const previousPairings =
            Array.isArray(previous) && previous.every(Number.isSafeInteger) ? previous : undefined
          const receipt = { ...chat, pairingRevision, previousPairings }
          const local = includeKnownChatPairings(receipt)
          const deletionId = 'deletionId' in data ? data.deletionId : undefined
          if (typeof deletionId !== 'string' || !deletionId) {
            onDelete(undefined, local, local !== receipt)
            return
          }
          const { added, historyRowId } = record(
            deletionId,
            receipt,
            pairingRevision,
            local.previousPairings
          )
          if (!added.length) {
            return
          }
          const extended =
            local !== receipt &&
            added.some(
              (revision) => revision !== pairingRevision && !previousPairings?.includes(revision)
            )
          onDelete(
            historyRowId,
            { ...chat, pairingRevision: added[0], previousPairings: added.slice(1) },
            extended || historyRowId !== undefined
          )
          // Keep the original host, pairing and session IDs. Only strictly
          // new evidence travels on, never another delete request.
          if (extended) {
            send(local, { forwardedId: deletionId })
          }
        }
      }
      current = { profile, channel }
      stopRevisions = followPairings(profile, delivered, onDelete, send)
      return channel
    } catch {
      // Sandboxed or closing windows can lack a usable channel.
      return undefined
    }
  }
  function send(
    { hostId, sessionId, pairingRevision, deletedSessionIds, previousPairings }: DeletedChat,
    { forwardedId, historyRowId }: { forwardedId?: string; historyRowId?: string } = {}
  ) {
    try {
      const channel = listen()
      if (!channel) {
        return
      }
      const deletionId =
        forwardedId ?? (pairingRevision !== undefined ? createNonSecureContextUuid() : undefined)
      if (!forwardedId && deletionId && pairingRevision !== undefined) {
        record(
          deletionId,
          { hostId, sessionId, pairingRevision, deletedSessionIds },
          pairingRevision,
          previousPairings,
          historyRowId
        )
      }
      channel.postMessage({
        ...(deletionId && { deletionId }),
        hostId,
        sessionId,
        pairingRevision,
        ...(deletedSessionIds && { deletedSessionIds }),
        ...(previousPairings && { previousPairings })
      })
    } catch {
      // A closing window must not interrupt the deleting window's refresh.
    }
  }
  return { listen, send, close }
}
