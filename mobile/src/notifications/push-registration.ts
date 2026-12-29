import { ensureDesktopNotificationChannel } from './foreground-delivery/desktop-notification-channel'
import {
  createHostPushSupportCompletion,
  createHostPushState,
  type HostPushState,
  type HostPushSupportCompletion
} from './push-registration/host-push-registration-state'
import { AppState, Platform } from 'react-native'
import { startMobilePushLeaseRenewal } from './push-registration/mobile-push-lease-renewal'
import {
  loadNotificationDeliveryPreferences,
  notificationPreferencesFilter,
  saveNotificationDeliveryPreferences,
  type NotificationDeliveryPreferences
} from './delivery-policy/notification-delivery-preferences'
import { NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY as NOTIFICATIONS_REMOTE_PUSH_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { startRuntimeCapabilityProbe } from '../transport/connection/runtime-capability-probe'
import {
  sendRegister,
  sendUnregister
} from './push-registration/mobile-push-registration-operations'
import {
  loadPushNotificationsEnabled,
  loadRemotePushHostRegistrations,
  savePushNotificationsEnabled,
  saveRemotePushHostRegistrations
} from '../storage/preferences'
import {
  addPushTokenListener,
  getDevicePushToken,
  type MobilePushToken
} from './push-registration/push-token'
import { clearAppIconBadge } from './push-registration/app-icon-badge'
import { waitForPromiseWithSignal } from '../../../src/shared/concurrency/abort-signal-reason'

const REQUEST_TIMEOUT_MS = 5_000
const REMOVAL_TIMEOUT_MS = 2_000
const TOKEN_TIMEOUT_MS = 2_000

type RegistrationRecords = { registered: Set<string>; pending: Set<string> }

const hostsById = new Map<string, HostPushState>()

export function getHostPushSupported(hostId: string): boolean | null {
  return hostsById.get(hostId)?.supported ?? null
}
export function getHostPushSupportCompletion(
  hostId: string,
  client: UnvalidatedRpcRequestPort
): HostPushSupportCompletion | null {
  const connection = hostsById.get(hostId)?.connection
  return connection?.client === client ? connection.support : null
}

export function isHostPushRegistrationUnavailable(
  support: HostPushSupportCompletion | null
): boolean {
  return (
    support !== null &&
    !support.signal.aborted &&
    support.registrationUnavailable &&
    AppState.currentState === 'active'
  )
}

export async function waitForHostPushRegistration(
  hostId: string,
  support: HostPushSupportCompletion | null,
  signal: AbortSignal
): Promise<void> {
  const state = hostsById.get(hostId)
  if (!support || !state || state.connection.support !== support) {
    return
  }
  const pending = new AbortController()
  const cancel = () => pending.abort()
  const signals = [signal, support.signal]
  for (const source of signals) {
    source.addEventListener('abort', cancel, { once: true })
    if (source.aborted) {
      cancel()
    }
  }
  try {
    while (
      !pending.signal.aborted &&
      hostsById.get(hostId) === state &&
      state.connection.support === support
    ) {
      const chain = state.chain
      await waitForPromiseWithSignal(chain, pending.signal)
      if (state.chain === chain) {
        return
      }
    }
  } catch (error) {
    if (!pending.signal.aborted) {
      throw error
    }
  } finally {
    for (const source of signals) {
      source.removeEventListener('abort', cancel)
    }
  }
}

let registrationRecords: RegistrationRecords | null = null
let tokenPromise: Promise<MobilePushToken | null> | null = null
// A late registration must not overwrite a newer preference or consent choice.
let consentGeneration = 0

function hostState(hostId: string): HostPushState {
  let state = hostsById.get(hostId)
  if (!state) {
    state = createHostPushState()
    hostsById.set(hostId, state)
  }
  return state
}

async function readRecords(): Promise<RegistrationRecords> {
  if (!registrationRecords) {
    const stored = await loadRemotePushHostRegistrations()
    registrationRecords ??= {
      registered: new Set(stored.registeredHostIds),
      pending: new Set(stored.pendingUnregisterHostIds)
    }
  }
  return registrationRecords
}

async function mutateRecords(mutate: (value: RegistrationRecords) => void): Promise<void> {
  const value = await readRecords()
  mutate(value)
  await saveRemotePushHostRegistrations({
    registeredHostIds: [...value.registered],
    pendingUnregisterHostIds: [...value.pending]
  })
}

// A missing token is retried: APNs registration may still be in flight.
async function currentToken(): Promise<MobilePushToken | null> {
  await ensureDesktopNotificationChannel()
  if (!tokenPromise) {
    const pending: Promise<MobilePushToken | null> = getDevicePushToken().then((token) => {
      if (!token && tokenPromise === pending) {
        tokenPromise = null
      }
      return token
    })
    tokenPromise = pending
  }
  return tokenPromise
}

async function reconcileHost(hostId: string): Promise<void> {
  const state = hostsById.get(hostId)
  const client = state?.connection.client
  if (!state || !client) {
    return
  }
  const generation = consentGeneration
  const support = state.connection.support
  if (support) {
    support.registrationUnavailable = false
  }
  const isCurrent = () =>
    hostsById.get(hostId) === state &&
    state.connection.client === client &&
    state.connection.support === support
  const value = await readRecords()
  // Unregister intent takes priority even before the capability probe answers.
  if (value.pending.has(hostId)) {
    if (state.supported === false || !(await sendUnregister(client, REQUEST_TIMEOUT_MS))) {
      return
    }
    await mutateRecords((current) => {
      current.pending.delete(hostId)
      current.registered.delete(hostId)
    })
    // A preference change can invalidate a register without disabling push.
    if (!(await loadPushNotificationsEnabled())) {
      return
    }
  }
  if (state.supported == null) {
    if (!isCurrent()) {
      return
    }
    state.capabilityProbeStop ??= startRuntimeCapabilityProbe(client, (capabilities) => {
      if (!isCurrent()) {
        return
      }
      state.supported = capabilities.includes(NOTIFICATIONS_REMOTE_PUSH_CAPABILITY)
      state.connection.support?.complete(state.supported)
      void enqueueReconcile(hostId)
    })
    return
  }
  if (!state.supported || !isCurrent()) {
    return
  }
  if (!(await loadPushNotificationsEnabled())) {
    // Saved consent recovers a disable even if its pending-record write failed.
    if (await sendUnregister(client, REQUEST_TIMEOUT_MS)) {
      await mutateRecords((current) => {
        current.pending.delete(hostId)
        current.registered.delete(hostId)
      })
    }
    return
  }
  if (AppState.currentState !== 'active') {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const token = await Promise.race([
    currentToken(),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TOKEN_TIMEOUT_MS)
    })
  ]).finally(() => clearTimeout(timer))
  const filter = notificationPreferencesFilter(await loadNotificationDeliveryPreferences())
  if (
    !token ||
    !isCurrent() ||
    generation !== consentGeneration ||
    AppState.currentState !== 'active'
  ) {
    return
  }
  const registered = await sendRegister(client, token, filter)
  if (registered !== 'registered' || hostsById.get(hostId) !== state) {
    // Only a confirmed unreachable gateway on a fresh route permits live fallback.
    if (
      registered === 'gateway-unreachable' &&
      support &&
      isCurrent() &&
      generation === consentGeneration &&
      !value.registered.has(hostId) &&
      !value.pending.has(hostId)
    ) {
      support.registrationUnavailable = true
    }
    return
  }
  if (generation !== consentGeneration) {
    await mutateRecords((current) => current.pending.add(hostId))
    void enqueueReconcile(hostId)
    return
  }
  await mutateRecords((current) => current.registered.add(hostId))
}

function enqueueReconcile(hostId: string): Promise<void> {
  const state = hostState(hostId)
  const run = state.chain
    .then(() => (hostsById.get(hostId) === state ? reconcileHost(hostId) : undefined))
    .catch(() => {
      console.warn('[push] Failed to reconcile notification registration')
    })
  state.chain = run
  return run
}

async function reconcileAllHosts(): Promise<void> {
  await Promise.all([...hostsById.keys()].map((hostId) => enqueueReconcile(hostId)))
}

// Keep tracked host intent across disconnects; this disposer detaches only its current connected client.
export function attachPushRegistration(
  hostId: string,
  client: UnvalidatedRpcRequestPort
): () => void {
  const state = hostState(hostId)
  if (state.connection.client !== client) {
    state.capabilityProbeStop?.()
    state.capabilityProbeStop = null
    state.connection.support?.retire()
    state.connection.support = createHostPushSupportCompletion()
    state.connection.client = client
    state.supported = null
  }
  void enqueueReconcile(hostId)
  const connection = state.connection
  return () => {
    if (connection.client === client) {
      connection.support?.retire()
      connection.support = null
      connection.client = null
      state.capabilityProbeStop?.()
      state.capabilityProbeStop = null
      state.supported = null
      const current = hostsById.get(hostId)
      if (current && current !== state) {
        current.capabilityProbeStop?.()
        current.capabilityProbeStop = null
        current.supported = null
      }
    }
  }
}

// Consent completion covers local persistence; host reconciliation runs in the background.
export async function setRemotePushEnabled(enabled: boolean): Promise<void> {
  consentGeneration++
  await savePushNotificationsEnabled(enabled)
  try {
    await mutateRecords((current) => {
      if (!enabled) {
        for (const hostId of current.registered) {
          current.pending.add(hostId)
        }
        return
      }
      current.pending.clear()
    })
  } finally {
    void reconcileAllHosts()
  }
}

export async function setNotificationDeliveryPreferences(
  value: NotificationDeliveryPreferences
): Promise<void> {
  consentGeneration++
  await saveNotificationDeliveryPreferences(value)
  await reconcileAllHosts()
}

// Offline hosts retain the registration until unpaired or its mobile-use lease expires.
export async function unregisterPushForRemovedHost(hostId: string): Promise<() => void> {
  const state = hostsById.get(hostId)
  // Retire ownership before waiting for earlier RPCs to settle.
  hostsById.delete(hostId)
  state?.connection.support?.retire()
  state?.capabilityProbeStop?.()
  if (state) {
    state.capabilityProbeStop = null
  }
  await state?.chain
  if (state?.connection.client && state.supported !== false) {
    await sendUnregister(state.connection.client, REMOVAL_TIMEOUT_MS)
  }
  await mutateRecords((current) => {
    current.registered.delete(hostId)
    current.pending.delete(hostId)
  }).catch(() => {})
  return () => {
    if (state && !hostsById.has(hostId)) {
      // Preserve disconnect ownership without reviving stale registration work.
      state.connection.support = state.connection.client ? createHostPushSupportCompletion() : null
      hostsById.set(hostId, { ...state, supported: null, capabilityProbeStop: null })
      void enqueueReconcile(hostId)
    }
  }
}

// Provider token rollover invalidates delivery, so refresh every connected host immediately.
export function startPushTokenSync(): () => void {
  // Orca no longer sends icon counts; opening the app clears one an earlier version left behind.
  let stopAppState: (() => void) | undefined
  if (Platform.OS === 'ios') {
    if (AppState.currentState === 'active') {
      clearAppIconBadge()
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        clearAppIconBadge()
      }
    })
    stopAppState = () => sub.remove()
  }
  const stopLease = startMobilePushLeaseRenewal(reconcileAllHosts)
  const stopToken = addPushTokenListener((token) => {
    tokenPromise = Promise.resolve(token)
    void reconcileAllHosts()
  })
  return () => {
    stopAppState?.()
    stopLease()
    stopToken()
  }
}
