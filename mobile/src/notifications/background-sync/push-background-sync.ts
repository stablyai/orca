import { AppState, Platform } from 'react-native'
import * as z from 'zod'
import { hostSnapshotAffirmsWorktreeContents } from '../../../../src/shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { encodeBase64Url } from '../../../../src/shared/text/base64-url'
import { showPassOf } from '../../account/computers/phone-pass'
import { processDeviceStore } from '../../device-store/device-store'
import { loadHosts } from '../../host-catalog/host-store'
import { isHostUserDisconnected } from '../../host-catalog/host-user-disconnect'
import { readMobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  homeWorktreeCountsKey,
  hostWorktreeCatalogKey,
  hostWorktreeCatalogQuery
} from '../../host-screen/catalog/host-list-queries'
import { randomSecureBytes } from '../../platform/random-secure-bytes'
import { hostObserverOptions } from '../../query/host-query'
import {
  createHostQueryPersistence,
  persistedHostQueryKey,
  type HostQueryPersistence
} from '../../query/host-query-persistence'
import { keepNativeHostQueries } from '../../query/native-query-persistence'
import { createOrcaQueryClient, getActiveNativeQueryClient } from '../../query/orca-query-client'
import { withRememberedNativeChatIdentity } from '../../session/native-chat/conversation/mobile-native-chat-eligibility'
import { sessionTabsFamily, sessionTabsKey } from '../../session/tabs/mobile-session-last-tabs'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { sessionTabsListRead } from '../../session/tabs/mobile-session-tab-read-operations'
import { prepareMobileDeviceKeyAuthSession } from '../../transport/encryption/mobile-device-key-auth-session'
import { connectMobileRelayRpcSession } from '../../transport/relay/mobile-relay-rpc-session'
import { waitForAuthenticated } from '../../transport/relay/replacement-session-authentication'
import { homeWorktreeCountsQuery } from '../../worktree/catalog/home-host-worktree-fetch'
import type { OrcaPushPayload } from '../payload-identity/push-payload'
import { resolveHostIdForFingerprint } from '../payload-identity/push-host-fingerprint'

// Stay comfortably under iOS's ~30 s background remote-notification execution budget.
const BACKGROUND_SYNC_TIMEOUT_MS = 10_000
const BACKGROUND_SYNC_CONNECT_TIMEOUT_MS = 6_000
const BACKGROUND_SYNC_RPC_TIMEOUT_MS = 5_000
const BACKGROUND_SYNC_COOLDOWN_MS = 5_000
const MAX_COOLDOWN_ENTRIES = 32

const inFlightByFingerprint = new Set<string>()
const lastSyncByFingerprint = new Map<string, number>()

const sessionTabsReplySchema = z.looseObject({
  tabs: sessionTabsFamily.persist!.dataSchema,
  publicationEpoch: z.string().optional()
})

function recordSyncAttempt(fingerprint: string, now: number): void {
  if (
    lastSyncByFingerprint.size >= MAX_COOLDOWN_ENTRIES &&
    !lastSyncByFingerprint.has(fingerprint)
  ) {
    const oldest = lastSyncByFingerprint.keys().next().value
    if (oldest !== undefined) {
      lastSyncByFingerprint.delete(oldest)
    }
  }
  lastSyncByFingerprint.set(fingerprint, now)
}

/**
 * Best-effort headless E2EE sync triggered by a background push alert (#86942).
 * Refreshes the notified host's Home counts, catalog, and target workspace tabs into the
 * mounted native QueryClient (when warm) and encrypted DeviceStore so opening the app paints
 * up-to-date data on frame 1 without waiting for a cold connect.
 */
export async function syncPushNotificationInBackground(payload: OrcaPushPayload): Promise<void> {
  if (Platform.OS === 'web' || AppState.currentState === 'active') {
    return
  }
  const now = Date.now()
  if (inFlightByFingerprint.has(payload.hostFingerprint)) {
    return
  }
  const lastAttempt = lastSyncByFingerprint.get(payload.hostFingerprint)
  if (lastAttempt !== undefined && now - lastAttempt < BACKGROUND_SYNC_COOLDOWN_MS) {
    return
  }
  inFlightByFingerprint.add(payload.hostFingerprint)
  recordSyncAttempt(payload.hostFingerprint, now)

  const abortController = new AbortController()
  const abortListeners = new Set<() => void>()
  let session: ReturnType<typeof connectMobileRelayRpcSession> | null = null
  let resolveAborted: (() => void) | null = null
  const abortedPromise = new Promise<void>((resolve) => {
    resolveAborted = resolve
  })

  const triggerAbort = (): void => {
    if (!abortController.signal.aborted) {
      abortController.abort()
      // Close the socket immediately so in-flight RPCs abort on foreground return or deadline.
      session?.close()
      for (const listener of abortListeners) {
        listener()
      }
      resolveAborted?.()
    }
  }
  const subscribeAbort = (check: () => void): (() => void) => {
    abortListeners.add(check)
    return () => abortListeners.delete(check)
  }

  const deadline = setTimeout(triggerAbort, BACKGROUND_SYNC_TIMEOUT_MS)
  const appStateSub = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      triggerAbort()
    }
  })

  let ephemeralPersistence: HostQueryPersistence | null = null
  let ephemeralQueryClient: ReturnType<typeof createOrcaQueryClient> | null = null

  try {
    const store = processDeviceStore()
    if ((await store.open()) !== 'ready' || abortController.signal.aborted) {
      return
    }
    const hosts = await loadHosts()
    if (abortController.signal.aborted) {
      return
    }
    const hostId = resolveHostIdForFingerprint(payload.hostFingerprint, hosts)
    const host = hostId ? hosts.find((entry) => entry.id === hostId) : undefined
    // Never silently reconnect a host the user explicitly disconnected.
    if (!host?.relay || isHostUserDisconnected(host.id)) {
      return
    }
    const bundle = await readMobileRelayCredentialBundle(host.id, abortController.signal)
    if (!bundle || abortController.signal.aborted) {
      return
    }

    session = connectMobileRelayRpcSession({
      relay: host.relay,
      resumeToken: bundle.current.token,
      resumeCredentialVersion: bundle.current.version,
      resumeConfirmReqId: `bg-sync-${encodeBase64Url(randomSecureBytes(12))}`,
      deviceToken: host.deviceToken,
      desktopPublicKeyB64: host.publicKeyB64,
      requestTimeoutMs: BACKGROUND_SYNC_RPC_TIMEOUT_MS,
      hostId: host.id,
      showPass: showPassOf(host),
      prepareDeviceKeyAuth: (allowDeviceKey) =>
        prepareMobileDeviceKeyAuthSession({
          hostId: host.id,
          allowDeviceKey,
          deviceToken: host.deviceToken
        })
    })

    await waitForAuthenticated(
      session,
      BACKGROUND_SYNC_CONNECT_TIMEOUT_MS,
      () => abortController.signal.aborted,
      subscribeAbort
    )
    if (abortController.signal.aborted) {
      return
    }

    // Write directly into the mounted native QueryClient when warm so Home updates immediately,
    // falling back to an ephemeral client that flushes to DeviceStore on headless launches.
    const mountedClient = getActiveNativeQueryClient()
    let targetQueryClient: ReturnType<typeof createOrcaQueryClient>
    let targetPersistence: HostQueryPersistence | null
    if (mountedClient) {
      targetQueryClient = mountedClient
      targetPersistence = keepNativeHostQueries(mountedClient, host.id)
    } else {
      ephemeralQueryClient = createOrcaQueryClient()
      ephemeralPersistence = createHostQueryPersistence(ephemeralQueryClient, {
        hostId: host.id,
        read: (keys) => store.read(host.id, 'cache', keys),
        write: async (ops) => ({ written: (await store.write(host.id, 'cache', ops)).written })
      })
      targetQueryClient = ephemeralQueryClient
      targetPersistence = ephemeralPersistence
    }

    const activeClient = session
    const reads: Promise<unknown>[] = [
      // Reuse Home's exact fetcher so bot-home exclusion and active-worktree rules stay identical.
      homeWorktreeCountsQuery
        .fetch(activeClient, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, undefined, {
          live: true,
          previousFromStore: false,
          hostId: host.id
        })
        .then((counts) => {
          if (abortController.signal.aborted) {
            return
          }
          targetQueryClient
            .getQueryCache()
            .build(
              targetQueryClient,
              hostObserverOptions(
                homeWorktreeCountsQuery,
                null,
                host.id,
                HOST_LIST_TARGET,
                NO_HOST_LIST_INPUT
              )
            )
          targetQueryClient.setQueryData(homeWorktreeCountsKey(host.id), counts)
          if (counts.catalog) {
            targetQueryClient
              .getQueryCache()
              .build(
                targetQueryClient,
                hostObserverOptions(
                  hostWorktreeCatalogQuery,
                  null,
                  host.id,
                  HOST_LIST_TARGET,
                  NO_HOST_LIST_INPUT
                )
              )
            targetQueryClient.setQueryData(hostWorktreeCatalogKey(host.id), counts.catalog)
          }
        })
    ]

    if (
      payload.worktreeId &&
      (!payload.executionHost || payload.executionHost === 'local') &&
      sessionTabsFamily.persist
    ) {
      const targetWorktreeId = payload.worktreeId
      const tabsPersist = sessionTabsFamily.persist
      reads.push(
        sessionTabsListRead
          .request(
            activeClient,
            { worktree: `id:${targetWorktreeId}` },
            { timeoutMs: BACKGROUND_SYNC_RPC_TIMEOUT_MS }
          )
          .then(async (reply) => {
            if (abortController.signal.aborted) {
              return
            }
            const parsed = sessionTabsReplySchema.safeParse(sessionTabsListRead.interpret(reply))
            if (!parsed.success) {
              return
            }
            // An unpublished frame lists no tabs and proves none closed; keep the remembered strip.
            if (
              !hostSnapshotAffirmsWorktreeContents({
                publicationEpoch: parsed.data.publicationEpoch,
                snapshotVersion: 0
              })
            ) {
              return
            }
            const key = sessionTabsKey(host.id, 'local', targetWorktreeId)
            const stored = persistedHostQueryKey(sessionTabsFamily, key)
            await targetPersistence?.restore(stored ? [stored] : [])
            if (abortController.signal.aborted) {
              return
            }
            targetQueryClient.getQueryCache().build(targetQueryClient, {
              queryKey: key,
              meta: { streamBacked: true, persist: tabsPersist }
            })
            const previous = targetQueryClient.getQueryData<MobileSessionTab[]>(key)
            targetQueryClient.setQueryData(
              key,
              // The stored strip drops live state, which alone says which chat a terminal holds.
              withRememberedNativeChatIdentity(parsed.data.tabs, previous ?? [])
            )
          })
      )
    }

    await Promise.race([Promise.allSettled(reads), abortedPromise])
    if (!abortController.signal.aborted) {
      await targetPersistence?.flush()
    }
  } catch {
    // Background prefetch is strictly best-effort; never crash the headless notification task.
  } finally {
    clearTimeout(deadline)
    appStateSub.remove()
    abortListeners.clear()
    session?.close()
    ephemeralPersistence?.stop()
    ephemeralQueryClient?.clear()
    inFlightByFingerprint.delete(payload.hostFingerprint)
  }
}
