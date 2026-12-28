import { AppState, Platform } from 'react-native'
import * as z from 'zod'
import { encodeBase64Url } from '../../../../src/shared/text/base64-url'
import { showPassOf } from '../../account/computers/phone-pass'
import { processDeviceStore } from '../../device-store/device-store'
import { loadHosts } from '../../host-catalog/host-store'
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
import { createHostQueryPersistence } from '../../query/host-query-persistence'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { sessionTabsFamily, sessionTabsKey } from '../../session/tabs/mobile-session-last-tabs'
import { sessionTabsListRead } from '../../session/tabs/mobile-session-tab-read-operations'
import { prepareMobileDeviceKeyAuthSession } from '../../transport/encryption/mobile-device-key-auth-session'
import { connectMobileRelayRpcSession } from '../../transport/relay/mobile-relay-rpc-session'
import { waitForAuthenticated } from '../../transport/relay/replacement-session-authentication'
import {
  homeWorktreeCountsQuery,
  type HomeWorktreeCounts
} from '../../worktree/catalog/home-host-worktree-fetch'
import { readWorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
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
  tabs: sessionTabsFamily.persist!.dataSchema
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

function summarizeWorktreeCounts(
  worktrees: readonly {
    isArchived?: boolean
    liveTerminalCount?: number
    hasAttachedPty?: boolean
  }[]
): HomeWorktreeCounts {
  let totalWorktrees = 0
  let activeCount = 0
  for (const row of worktrees) {
    if (row.isArchived === true) {
      continue
    }
    totalWorktrees += 1
    if ((row.liveTerminalCount ?? 0) > 0 || row.hasAttachedPty === true) {
      activeCount += 1
    }
  }
  return { totalWorktrees, activeCount, agents: [] }
}

/**
 * Best-effort headless E2EE sync triggered by a background push alert (#86942).
 * Refreshes the notified host's persisted catalog and target workspace tabs in DeviceStore
 * so opening the app paints up-to-date data on frame 1 without waiting for a cold connect.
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
  const triggerAbort = (): void => {
    if (!abortController.signal.aborted) {
      abortController.abort()
      for (const listener of abortListeners) {
        listener()
      }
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

  let session: ReturnType<typeof connectMobileRelayRpcSession> | null = null
  let persistence: ReturnType<typeof createHostQueryPersistence> | null = null
  let queryClient: ReturnType<typeof createOrcaQueryClient> | null = null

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
    if (!host?.relay) {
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

    queryClient = createOrcaQueryClient()
    persistence = createHostQueryPersistence(queryClient, {
      hostId: host.id,
      read: (keys) => store.read(host.id, 'cache', keys),
      write: async (ops) => ({ written: (await store.write(host.id, 'cache', ops)).written })
    })

    const activeClient = session
    const activeQueryClient = queryClient
    const reads: Promise<unknown>[] = [
      readWorktreeCatalogSnapshot(activeClient, undefined).then((catalog) => {
        if (abortController.signal.aborted) {
          return
        }
        activeQueryClient
          .getQueryCache()
          .build(
            activeQueryClient,
            hostObserverOptions(
              hostWorktreeCatalogQuery,
              null,
              host.id,
              HOST_LIST_TARGET,
              NO_HOST_LIST_INPUT
            )
          )
        activeQueryClient.setQueryData(hostWorktreeCatalogKey(host.id), catalog)
        activeQueryClient
          .getQueryCache()
          .build(
            activeQueryClient,
            hostObserverOptions(
              homeWorktreeCountsQuery,
              null,
              host.id,
              HOST_LIST_TARGET,
              NO_HOST_LIST_INPUT
            )
          )
        activeQueryClient.setQueryData(
          homeWorktreeCountsKey(host.id),
          summarizeWorktreeCounts(catalog.worktrees)
        )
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
          .then((reply) => {
            if (abortController.signal.aborted) {
              return
            }
            const parsed = sessionTabsReplySchema.safeParse(sessionTabsListRead.interpret(reply))
            if (!parsed.success) {
              return
            }
            const key = sessionTabsKey(host.id, 'local', targetWorktreeId)
            activeQueryClient.getQueryCache().build(activeQueryClient, {
              queryKey: key,
              meta: { streamBacked: true, persist: tabsPersist }
            })
            activeQueryClient.setQueryData(key, parsed.data.tabs)
          })
      )
    }

    await Promise.allSettled(reads)
    if (!abortController.signal.aborted) {
      await persistence.flush()
    }
  } catch {
    // Background prefetch is strictly best-effort; never crash the headless notification task.
  } finally {
    clearTimeout(deadline)
    appStateSub.remove()
    abortListeners.clear()
    session?.close()
    persistence?.stop()
    queryClient?.clear()
    inFlightByFingerprint.delete(payload.hostFingerprint)
  }
}
