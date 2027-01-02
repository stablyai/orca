// A paired machine's own WSL host, reached through that machine (runtime.client-relay.v1): each call
// goes on the machine's own control socket, naming the host in `executionHost`.
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost,
  type RelayedWslHostTarget
} from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { getPreferredPairedRuntimeConnection } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import type {
  RuntimeRequestGuard,
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { relayedWslHostConnection } from './relayed-wsl-host-connection'
import {
  noteRelayedWslHostAnswer,
  relayedWslHostRuntimeId,
  relayedWslHostRuntimeMatches
} from './relayed-wsl-host-runtime-ids'
import {
  clearRelayedWslHostIdleMark,
  isRelayedWslHostListedIdle,
  mayRelayedWslHostBeIdle
} from './relayed-wsl-host-idle-marks'
import {
  relayedWslHostCallBudgets,
  relayedWslHostStillStarting
} from './relayed-wsl-host-wake-wait'
import { clearRelayDialHolds } from '../connections/runtime-environment-relay-link'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import type {
  RemoteRuntimeSharedSubscription,
  SharedControlSubscriptionCallbacks
} from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { desktopRuntimeClientCapabilities } from '../connections/runtime-environment-shared-control-policy'
import {
  runtimeEnvironmentChangedFailure,
  runtimeEnvironmentRevisionFailure
} from '../requests/runtime-environment-revision-guard'
import {
  isRuntimeHostContactRevoked,
  isRuntimeHostPairingRefused
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { relayedWslPairingRefusal } from './relayed-wsl-pairing-refusal'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'

const DEFAULT_TIMEOUT_MS = 15_000

/** Why a call to a relayed host may not go out; null when it may. An older paired machine ignores
 *  `executionHost` and would run the call on itself, so a relay it never vouched for is refused. */
export function relayedWslHostRefusal(
  pairedEnvironmentId: string
): RuntimeRpcFailure['error'] | null {
  if (isRuntimeEnvironmentManuallyDisconnected(pairedEnvironmentId)) {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    return {
      code: 'runtime_manually_disconnected',
      message: translate(
        'relayedWsl.errors.computerDisconnected',
        'The computer this WSL host runs on is disconnected.'
      ),
      data: { requestSent: false }
    }
  }
  const snapshot = getRuntimeEnvironmentStatusSnapshot(pairedEnvironmentId)
  const verified = snapshot?.verification === 'verified' && !snapshot.retired
  const relays =
    snapshot?.status?.capabilities?.includes(RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY) === true
  if (verified && relays) {
    return null
  }
  if (isRuntimeHostPairingRefused({ snapshot })) {
    return relayedWslPairingRefusal(snapshot?.blockedReason)
  }
  // Only a machine that answered without the relay is too old; one not answering is just offline.
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return {
    code: 'remote_runtime_unavailable',
    message: verified
      ? translate(
          'relayedWsl.errors.computerNeedsUpdate',
          'The computer this WSL host runs on needs an Orca update to open it from here.'
        )
      : translate(
          'relayedWsl.errors.computerNotConnected',
          'The computer this WSL host runs on isn’t connected. Reconnect to it, then try again.'
        ),
    data: { requestSent: false }
  }
}

/** Paired and not disconnected by its user, just not answering now: what it last listed stands.
 *  One that refused this client or was retired (blocked, revoked) is not offline: its hosts go. */
export function relayedWslMachineOffline(pairedEnvironmentId: string): boolean {
  const snapshot = getRuntimeEnvironmentStatusSnapshot(pairedEnvironmentId)
  return (
    !isRuntimeEnvironmentManuallyDisconnected(pairedEnvironmentId) &&
    snapshot?.verification !== 'verified' &&
    !isRuntimeHostContactRevoked({ snapshot })
  )
}

// The team update policy gates a host's updates in the window that owns that host; this one
// never updates a host it reaches through another computer.
const UPDATER_WRITES: ReadonlySet<string> = new Set([
  'updater.check',
  'updater.download',
  'updater.install'
])

type RelayedCall = {
  method: string
  params?: unknown
  timeoutMs?: number
  responseTimeoutMs?: number
  /** The paired machine's pairing the window read the host through; a re-pair since refuses. */
  expectedEnvironmentPairingRevision?: number
  /** Refused unless it names the runtime this host last answered with. */
  expectedEnvironmentRuntimeId?: string
  background?: boolean
  /** A person asked for it: the one call that may reach a host its machine listed idle. */
  wake?: boolean
  /** An explicit act, not an inferred gesture: the one call its machine may reconnect a host for. */
  personAsked?: boolean
  /** False for a person's follow-up to a call that already waited through the host's wake. */
  wakeBudget?: false
  orchestrationRequestId?: string
  signal?: AbortSignal
  /** Rechecked on the paired machine's connection immediately before the request is written. */
  prepareGuard?: RuntimeRequestGuard
  /** Called once the request is on the machine's socket. */
  onDispatched?: () => void
}

export async function callRelayedWslHost<TResult = unknown>(
  userDataPath: string,
  target: RelayedWslHostTarget,
  call: RelayedCall
): Promise<RuntimeRpcResponse<TResult>> {
  const { method } = call
  if (isPersonStatusWakeOfIdleHost(target, call)) {
    // The machine wakes an idle host for a status read at most once per 15 minutes (a phone's
    // screen polls it); a person's wake goes out as a call first, as Connect's does. Its answer, or
    // its timeout, is the status read's to give, and that read already waited through the wake.
    await wakeWithACall(userDataPath, target, {
      timeoutMs: call.timeoutMs,
      expectedEnvironmentPairingRevision: call.expectedEnvironmentPairingRevision,
      signal: call.signal,
      personAsked: call.personAsked
    })
    return callRelayedWslHost<TResult>(userDataPath, target, { ...call, wakeBudget: false })
  }
  const refusal = refusalBeforeSend(target, method)
  if (refusal) {
    return { id: method, ok: false, error: refusal }
  }
  const environment = await resolveEnvironment(userDataPath, target.pairedEnvironmentId)
  const expectedRuntimeId = call.expectedEnvironmentRuntimeId
  const changed =
    expectedRuntimeId !== undefined && !relayedWslHostRuntimeMatches(target, expectedRuntimeId)
      ? runtimeEnvironmentChangedFailure(environment, method)
      : runtimeEnvironmentRevisionFailure(
          environment,
          call.expectedEnvironmentPairingRevision,
          method
        )
  if (changed) {
    return changed
  }
  const { orchestrationRequestId } = call
  const connection = relayedWslHostConnection(
    environment.id,
    getPreferredPairedRuntimeConnection(environment)
  )
  // A caller that forgot to tag its call still can't wake a host listed idle: only a person's may.
  const idlePassive =
    call.background === true || (call.wake !== true && mayRelayedWslHostBeIdle(target))
  // A follow-up to a call that already asked never spends a second reconnect attempt.
  const personAsked =
    call.personAsked === true && call.background !== true && call.wakeBudget !== false
  const knownHostRuntimeId = relayedWslHostRuntimeId(target)
  // Read before the call: a host listed idle is the one a timeout may mean is still waking.
  const listedIdle = isRelayedWslHostListedIdle(target)
  const budgets = relayedWslHostCallBudgets({
    ...call,
    timeoutMs: call.timeoutMs ?? DEFAULT_TIMEOUT_MS
  })
  let response: RuntimeRpcResponse<TResult>
  try {
    response = await connection.request<TResult>(
      method,
      call.params,
      budgets.timeoutMs,
      {
        executionHost: relayedWslExecutionHost(target),
        ...(personAsked ? { personAsked } : {}),
        ...(orchestrationRequestId ? { orchestrationRequestId } : {})
      },
      call.signal,
      {
        idlePassive,
        responseTimeoutMs: budgets.responseTimeoutMs,
        prepareGuard: call.prepareGuard,
        onDispatched: call.onDispatched
      }
    )
  } catch (error) {
    const stillStarting =
      call.wake === true && call.background !== true && listedIdle
        ? relayedWslHostStillStarting<TResult>(error, method, environment)
        : null
    if (stillStarting) {
      return stillStarting
    }
    throw error
  }
  noteAnswer(target, environment.runtimeId, knownHostRuntimeId, method, response)
  return machineRefusalForThisClient(response, environment)
}

/** Any call of a person wakes the host; what it answers does not matter here. */
function wakeWithACall(
  userDataPath: string,
  target: RelayedWslHostTarget,
  call: Omit<RelayedCall, 'method' | 'wake'>
): Promise<unknown> {
  return callRelayedWslHost(userDataPath, target, { ...call, method: 'ui.get', wake: true }).catch(
    () => undefined
  )
}

function refusalBeforeSend(
  target: RelayedWslHostTarget,
  method: string
): RuntimeRpcFailure['error'] | null {
  if (!UPDATER_WRITES.has(method)) {
    return relayedWslHostRefusal(target.pairedEnvironmentId)
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return {
    code: 'forbidden',
    message: translate(
      'relayedWsl.errors.updateFromHostComputer',
      'Update this WSL host from Orca on the computer it runs on.'
    )
  }
}

/** Keeps what an answer proves: that the host runs, and which runtime it is. */
function noteAnswer(
  target: RelayedWslHostTarget,
  machineRuntimeId: string | null,
  knownHostRuntimeId: string | undefined,
  method: string,
  response: RuntimeRpcResponse<unknown>
): void {
  // Conservative: only an ok answer from the host's own known runtime proves it runs; the
  // machine's own answer, or an unknown runtime, waits for the next list instead.
  const answeredBy = response._meta?.runtimeId
  if (
    response.ok &&
    answeredBy &&
    answeredBy !== machineRuntimeId &&
    answeredBy === knownHostRuntimeId
  ) {
    clearRelayedWslHostIdleMark(target)
  }
  noteRelayedWslHostAnswer(target, machineRuntimeId, method, response)
}

function isPersonStatusWakeOfIdleHost(target: RelayedWslHostTarget, call: RelayedCall): boolean {
  return (
    call.method === 'status.get' &&
    call.wake === true &&
    call.background !== true &&
    call.wakeBudget !== false &&
    mayRelayedWslHostBeIdle(target)
  )
}

/** The paired machine refuses a host it can't reach in words for its own phone ("on your
 *  computer"); here that computer is the machine, so the refusal names it instead. */
function machineRefusalForThisClient<TResult>(
  response: RuntimeRpcResponse<TResult>,
  machine: { name: string; runtimeId?: string | null }
): RuntimeRpcResponse<TResult> {
  const fromMachine = !response._meta?.runtimeId || response._meta.runtimeId === machine.runtimeId
  if (response.ok || response.error.code !== 'remote_runtime_unavailable' || !fromMachine) {
    return response
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const message = translate(
    'relayedWsl.errors.machineCantReach',
    '{{machine}} can’t reach this WSL host right now. If it’s stopped, start it in Orca on {{machine}}, then try again.',
    { machine: machine.name }
  )
  return { ...response, error: { ...response.error, message } }
}

/** A window's call to a relayed WSL host, sent through its paired machine; null for any other host. */
export function relayedWslHostCall(
  userDataPath: string,
  args: { selector: string } & RelayedCall
): Promise<RuntimeRpcResponse<unknown>> | null {
  const target = parseRelayedWslHostEnvironmentId(args.selector)
  return target ? callRelayedWslHost(userDataPath, target, args) : null
}

/** A relayed stream, always on a binary channel of the paired machine's relay socket. */
export function subscribeRelayedWslHost(
  pairedConnection: PairedRuntimeConnection,
  pairedEnvironmentId: string,
  executionHost: `runtime:${string}`,
  stream: {
    method: string
    params: unknown
    timeoutMs: number
    callbacks: SharedControlSubscriptionCallbacks<unknown>
    idlePassive?: boolean
    personAsked?: boolean
    signal?: AbortSignal
    /** What the stream's own socket would add, as a port forward's attach declares its tunnel. */
    channelCapabilities?: readonly RuntimeCapability[]
  }
): Promise<RemoteRuntimeSharedSubscription> {
  return relayedWslHostConnection(pairedEnvironmentId, pairedConnection).subscribe(
    stream.method,
    stream.params,
    stream.timeoutMs,
    stream.callbacks,
    stream.signal,
    {
      binaryChannel: true,
      executionHost,
      channelCapabilities: remoteRuntimeClientCapabilities([
        ...desktopRuntimeClientCapabilities(pairedEnvironmentId),
        ...(stream.channelCapabilities ?? [])
      ]),
      idlePassive: stream.idlePassive,
      personAsked: stream.personAsked
    }
  )
}

/** Connect on a relayed host: lift its machine's Relay dial holds, then read the host's status.
 *  For a relayed host every Connect is a person's click (status bar, Settings, composer,
 *  add-project, outage cards), so it may wake a host its machine stopped idle. The one connect
 *  from an effect, New bot's auto-wake of a picked sleeping host, is for local WSL hosts only and
 *  never reaches here. Its machine wakes for a status read at most once per 15 minutes, so a call
 *  goes first, which wakes on any machine; the status read then reaches a running host. */
export async function connectRelayedWslHost(
  userDataPath: string,
  target: RelayedWslHostTarget,
  timeoutMs?: number
): Promise<RuntimeRpcResponse<RuntimeStatus>> {
  clearRelayDialHolds(target.pairedEnvironmentId)
  // Its answer, or a timeout or unready socket, is the status read's to give: it runs regardless.
  await wakeWithACall(userDataPath, target, { timeoutMs, personAsked: true })
  // The read above already waited through any wake: a hung machine must not hold Connect twice.
  return await callRelayedWslHost<RuntimeStatus>(userDataPath, target, {
    method: 'status.get',
    timeoutMs,
    wake: true,
    wakeBudget: false
  })
}
