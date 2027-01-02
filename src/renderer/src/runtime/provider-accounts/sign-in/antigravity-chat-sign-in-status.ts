import type {
  AntigravityChatAuth,
  AntigravityChatSignInIntent,
  AntigravityChatSignInState,
  AntigravityChatSignInStatus
} from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { onRuntimeEnvironmentsRetired } from '../../rpc/environment-revisions/runtime-environment-revision'
import { forgetHostModelCatalogSnapshots } from '../../native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  applySettledAntigravityAuth,
  initialAntigravityAuthVersions,
  type AntigravityAuthVersions
} from './antigravity-chat-auth-version'
import {
  createRevisionedHostStateStore,
  type RevisionedHostSnapshot
} from '../../hosts/observations/revisioned-host-state-store'
import {
  callAntigravityChatSignIn,
  subscribeAntigravityChatSignIn
} from './runtime-antigravity-accounts-client'
import {
  endedSignInFlowKey as endedFlowKey,
  NO_SIGN_IN_NOTES as NO_NOTES,
  reconcileSignInNotes,
  startRejectionNotesPatch,
  type SignInHostStatus as HostStatus,
  type SignInNotes as Notes
} from './antigravity-chat-sign-in-notes'

/**
 * Each host's Antigravity chat sign-in, followed like an install's status: every Settings row for
 * a host shows the same flow and the server's last sign-in answer, from another client's flow too.
 */

export type AntigravityChatSignInView = {
  /** Whether the host has answered; `readFailed` says nothing about the sign-in. */
  status: RevisionedHostSnapshot<AntigravityChatSignInStatus>['kind']
  flow: AntigravityChatSignInState | null
  auth: AntigravityChatAuth
  /** Why this client's last request failed; empty when it gave no reason. */
  error: string | null
  /** The browser could not open the link this client asked for. */
  openFailed: boolean
  awaitingFlowId?: string
  retryIntent: AntigravityChatSignInIntent
}

type Local = {
  owner: RuntimeClientTarget
  observers: number
  /** The flow this client started while shown, whose link it handles once. */
  opens: string | null
  starts: number
  /** In-flight Start tickets waiting for the host to reply. */
  inFlightStarts: Set<number>
  /** Flows from aborted Starts held until concurrent Starts settle. */
  abandonedFlows: Map<
    string,
    { runtimeId: string | undefined; previousRuntime: string | undefined; ticket: number }
  >
  /** Latest non-aborted Start accepted by the host. */
  claimedFlow: { flowId: string; runtimeId: string | undefined; ticket: number } | null
  /** Settled sign-in and catalog-refresh counters per host. */
  versions: AntigravityAuthVersions
  notes: Notes
  retrySignInAgain: boolean
}

const hostKey = (owner: RuntimeClientTarget): string =>
  owner.kind === 'local' ? '' : owner.environmentId

const signIns = createRevisionedHostStateStore<RuntimeClientTarget, HostStatus>({
  key: hostKey,
  hostKey,
  subscribe: subscribeAntigravityChatSignIn
})
const locals = new Map<string, Local>()
type Shown = {
  snapshot: RevisionedHostSnapshot<HostStatus>
  notes: Notes
  view: AntigravityChatSignInView
}
const views = new Map<string, Shown>()
const listeners = new Set<() => void>()

export const antigravityChatSignInRunning = (
  flow: AntigravityChatSignInState | null
): flow is AntigravityChatSignInState =>
  flow?.phase === 'starting' || flow?.phase === 'waiting' || flow?.phase === 'verifying'

const observed = (owner: RuntimeClientTarget): HostStatus | null => {
  const snapshot = signIns.read(owner)
  return snapshot.kind === 'known' ? snapshot.state : null
}
const stateFor = (owner: RuntimeClientTarget): HostStatus | null =>
  locals.get(hostKey(owner))?.notes.attempt?.receipt ?? observed(owner)
const flowOf = (owner: RuntimeClientTarget): AntigravityChatSignInState | null =>
  stateFor(owner)?.flow ?? null

function reconcile(local: Local): void {
  local.notes = reconcileSignInNotes(local.notes, observed(local.owner))
}

function localFor(owner: RuntimeClientTarget): Local {
  let local = locals.get(hostKey(owner))
  if (!local) {
    local = {
      owner,
      observers: 0,
      opens: null,
      starts: 0,
      inFlightStarts: new Set(),
      abandonedFlows: new Map(),
      claimedFlow: null,
      versions: initialAntigravityAuthVersions(),
      notes: NO_NOTES,
      retrySignInAgain: false
    }
    locals.set(hostKey(owner), local)
  }
  return local
}

function trackSettledAuthChange(local: Local): void {
  if (applySettledAntigravityAuth(local.versions, observed(local.owner))) {
    forgetHostModelCatalogSnapshots(local.owner, ['antigravity'])
  }
}

function note(local: Local, patch: Partial<Notes>): void {
  local.notes = { ...local.notes, ...patch }
  reconcile(local)
  listeners.forEach((listener) => listener())
}

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : '')

/** Handles the link of a flow this client started, once, when the host first shows it. */
function openStartedLinks(): void {
  for (const local of locals.values()) {
    const flow = flowOf(local.owner)
    const openId = local.opens
    if (openId && flow?.flowId === openId && flow.phase === 'waiting' && flow.url) {
      local.opens = null
      if (local.owner.kind === 'local' && !isWebClientLocation() && flow.hostOpenedBrowser) {
        continue
      }
      void window.api.shell.openUrl(flow.url).catch(() => {
        if (flowOf(local.owner)?.flowId === openId) {
          note(local, { openFailed: true })
        }
      })
    }
  }
}
signIns.subscribe(() => {
  locals.forEach((local) => {
    reconcile(local)
    trackSettledAuthChange(local)
  })
  openStartedLinks()
})
onRuntimeEnvironmentsRetired((ids) => {
  for (const id of ids) {
    const local = locals.get(id)
    if (local) {
      local.starts += 1
      local.inFlightStarts.clear()
      local.abandonedFlows.clear()
      local.claimedFlow = null
      local.opens = null
      local.versions.lastSettled = null
      local.retrySignInAgain = false
      note(local, NO_NOTES)
    }
  }
})

function observedStartedFlowId(
  attempt: {
    intent: AntigravityChatSignInIntent
    hadBaseline: boolean
    previousFlow: string | null | undefined
    previousRuntime: string | undefined
    previousRevision: number | undefined
  },
  current: HostStatus | null
): string | null {
  const flow = current?.flow
  if (!current || !flow?.flowId || !antigravityChatSignInRunning(flow)) {
    return null
  }
  if (flow.intent !== attempt.intent) {
    return null
  }
  if (
    attempt.previousRuntime !== undefined &&
    current.runtimeId !== undefined &&
    current.runtimeId !== attempt.previousRuntime
  ) {
    return null
  }
  const stale =
    attempt.previousRevision !== undefined &&
    current.runtimeId === attempt.previousRuntime &&
    current.revision <= attempt.previousRevision
  if (stale || (attempt.hadBaseline && flow.flowId === attempt.previousFlow)) {
    return null
  }
  return flow.flowId
}

function supersededByClaim(local: Local, runtimeId: string | undefined, ticket: number): boolean {
  const claimed = local.claimedFlow
  return (
    claimed !== null &&
    claimed.ticket > ticket &&
    (claimed.runtimeId === undefined || runtimeId === undefined || claimed.runtimeId === runtimeId)
  )
}

function isRuntimeDisplaced(
  current: HostStatus | null,
  previousRuntime: string | undefined,
  runtimeId: string | undefined
): boolean {
  return (
    current?.runtimeId !== undefined &&
    current.runtimeId !== previousRuntime &&
    current.runtimeId !== runtimeId
  )
}

function recordAbandonedFlow(
  local: Local,
  flowId: string,
  runtimeId: string | undefined,
  previousRuntime: string | undefined,
  ticket: number
): void {
  if (supersededByClaim(local, runtimeId, ticket)) {
    return
  }
  const existing = local.abandonedFlows.get(flowId)
  if (!existing || existing.ticket < ticket) {
    local.abandonedFlows.set(flowId, { runtimeId, previousRuntime, ticket })
  }
}

async function flushAbandonedFlows(local: Local): Promise<void> {
  if (local.inFlightStarts.size > 0 || local.abandonedFlows.size === 0) {
    return
  }
  const pending = [...local.abandonedFlows.entries()]
  local.abandonedFlows.clear()
  const current = observed(local.owner)
  for (const [flowId, { runtimeId, previousRuntime, ticket }] of pending) {
    if (
      supersededByClaim(local, runtimeId, ticket) ||
      isRuntimeDisplaced(current, previousRuntime, runtimeId)
    ) {
      continue
    }
    await cancelAntigravityChatSignIn(local.owner, flowId)
  }
}

function recordAcceptedStart({
  local,
  attempt,
  result,
  runtimeId,
  current,
  repeat,
  openBrowser
}: {
  local: Local
  attempt: {
    intent: AntigravityChatSignInIntent
    hadBaseline: boolean
    previousFlow: string | null | undefined
    previousRuntime: string | undefined
    previousRevision: number | undefined
  }
  result: { flowId: string; status?: AntigravityChatSignInStatus }
  runtimeId: string
  current: HostStatus | null
  repeat: boolean
  openBrowser: boolean
}): void {
  local.retrySignInAgain = result.flowId === attempt.previousFlow ? local.retrySignInAgain : repeat
  local.opens = openBrowser && local.observers > 0 ? result.flowId : null
  note(local, {
    attempt: {
      ...attempt,
      previousRuntime: attempt.previousRuntime ?? current?.runtimeId,
      accepted: { flowId: result.flowId, runtimeId },
      ...(result.status ? { receipt: { ...result.status, runtimeId } } : {})
    }
  })
}

/** Starts a sign-in on the host, or rejoins this client's running one; the host's status shows it. */
export async function startAntigravityChatSignIn(
  owner: RuntimeClientTarget,
  intent: AntigravityChatSignInIntent,
  options: {
    openBrowser?: boolean
    signal?: AbortSignal
    signInAgain?: boolean
    retry?: boolean
  } = {}
): Promise<string | null> {
  const local = localFor(owner)
  const repeat = options.signInAgain ?? (options.retry === true && local.retrySignInAgain)
  const ticket = ++local.starts
  local.inFlightStarts.add(ticket)
  const baseline = stateFor(owner)
  const attempt = {
    intent,
    hadBaseline: baseline !== null,
    previousFlow: baseline?.flow?.flowId,
    previousRuntime: baseline?.runtimeId,
    previousRevision: baseline?.revision
  }
  const dismissedFlow = baseline?.flow?.verificationRequired
    ? (local.notes.dismissedFlow ?? null)
    : (endedFlowKey(baseline?.flow) ?? local.notes.dismissedFlow ?? null)
  note(local, { ...NO_NOTES, dismissedFlow, attempt })
  try {
    const { result, _meta } = await callAntigravityChatSignIn(owner, 'Start', {
      intent,
      ...(repeat && owner.kind === 'local' ? { signInAgain: true } : {})
    })
    if (!local.inFlightStarts.has(ticket)) {
      return null
    }
    const current = observed(owner)
    if (isRuntimeDisplaced(current, attempt.previousRuntime, _meta.runtimeId)) {
      if (ticket === local.starts) {
        note(local, { attempt: null })
      }
      return null
    }
    if (options.signal?.aborted) {
      if (ticket === local.starts) {
        recordAcceptedStart({
          local,
          attempt,
          result,
          runtimeId: _meta.runtimeId,
          current,
          repeat,
          openBrowser: false
        })
      }
      // Wait for any concurrent Start so a rejoined flow stays active and a rejected one does not.
      recordAbandonedFlow(local, result.flowId, _meta.runtimeId, attempt.previousRuntime, ticket)
      return null
    }
    if (ticket === local.starts) {
      local.claimedFlow = { flowId: result.flowId, runtimeId: _meta.runtimeId, ticket }
      recordAcceptedStart({
        local,
        attempt,
        result,
        runtimeId: _meta.runtimeId,
        current,
        repeat,
        openBrowser: options.openBrowser !== false
      })
      openStartedLinks()
      return result.flowId
    }
  } catch (cause) {
    if (!local.inFlightStarts.has(ticket)) {
      return null
    }
    const current = observed(owner)
    if (options.signal?.aborted) {
      const matchedFlowId = observedStartedFlowId(attempt, current)
      if (matchedFlowId) {
        recordAbandonedFlow(
          local,
          matchedFlowId,
          current?.runtimeId,
          attempt.previousRuntime,
          ticket
        )
      }
      if (ticket === local.starts) {
        note(local, { attempt: null })
      }
    } else if (ticket === local.starts) {
      const patch = startRejectionNotesPatch(local.notes, current, intent, message(cause))
      if (patch) {
        note(local, patch)
      }
    }
  } finally {
    if (local.inFlightStarts.delete(ticket)) {
      await flushAbandonedFlows(local)
    }
  }
  return null
}

/** Drops a start error, and an ended flow's failure, that described agy's previous login. */
export function clearAntigravityChatSignInError(owner: RuntimeClientTarget): void {
  const local = localFor(owner)
  const dismissedFlow = endedFlowKey(stateFor(owner)?.flow) ?? local.notes.dismissedFlow ?? null
  if (local.notes.error !== null || dismissedFlow !== (local.notes.dismissedFlow ?? null)) {
    note(local, {
      error: null,
      errorSource: null,
      errorFlow: null,
      failedIntent: null,
      dismissedFlow
    })
  }
}

/** Only the client that started a flow is told its id, so only it can cancel or complete it. */
const ownFlowId = (owner: RuntimeClientTarget): string | null => flowOf(owner)?.flowId ?? null

export async function cancelAntigravityChatSignIn(
  owner: RuntimeClientTarget,
  flowId = ownFlowId(owner)
): Promise<void> {
  if (flowId) {
    const local = localFor(owner)
    if (local.opens === flowId) {
      local.opens = null
    }
    await callAntigravityChatSignIn(owner, 'Cancel', { flowId }).catch((cause: unknown) => {
      const current = flowOf(owner)
      if (antigravityChatSignInRunning(current) && current.flowId === flowId) {
        note(localFor(owner), {
          error: message(cause),
          errorSource: 'cancel',
          errorFlow: flowId,
          failedIntent: null
        })
      }
    })
  }
}

/** Sends what Google showed after sign-in, its code or the page's address, to the host's agy.
 *  Resolves to the host's refusal, empty when it gave no reason, or null once it took it. */
export async function completeAntigravityChatSignIn(
  owner: RuntimeClientTarget,
  pasted: string
): Promise<string | null> {
  const flowId = ownFlowId(owner)
  if (!flowId) {
    return ''
  }
  return callAntigravityChatSignIn(owner, 'Complete', { flowId, callbackUrl: pasted }).then(
    () => null,
    message
  )
}

/** Follows the host's sign-in while a row shows it. Returns the release. */
export function observeAntigravityChatSignIn(owner: RuntimeClientTarget): () => void {
  const local = localFor(owner)
  local.observers += 1
  const release = signIns.observe(owner)
  return () => {
    release()
    local.observers -= 1
    if (local.observers === 0) {
      local.opens = null
    }
  }
}

export function readAntigravityChatSignIn(owner: RuntimeClientTarget): AntigravityChatSignInView {
  const snapshot = signIns.read(owner)
  const known = stateFor(owner)
  const flow = known?.flow ?? null
  // A dismissal covers only the flow it hid: once the host shows another, it lapses, so a later
  // failure reads again even when its words match. Lapsed before the cache is checked, so the
  // next read finds the same view.
  const local = locals.get(hostKey(owner))
  if (local?.notes.dismissedFlow && endedFlowKey(flow) !== local.notes.dismissedFlow) {
    local.notes = { ...local.notes, dismissedFlow: null }
  }
  const notes = local?.notes ?? NO_NOTES
  const cached = views.get(hostKey(owner))
  if (cached?.snapshot === snapshot && cached.notes === notes) {
    return cached.view
  }
  const visibleFlow =
    notes.dismissedFlow && endedFlowKey(flow) === notes.dismissedFlow ? null : flow
  const view = {
    status: known ? ('known' as const) : snapshot.kind,
    flow: visibleFlow,
    auth: known?.auth ?? 'unknown',
    error: notes.error,
    openFailed: notes.openFailed,
    awaitingFlowId: notes.attempt?.receipt ? undefined : notes.attempt?.accepted?.flowId,
    retryIntent: notes.attempt?.receipt
      ? (notes.attempt.receipt.flow?.intent ?? 'signIn')
      : (notes.attempt?.intent ?? notes.failedIntent ?? visibleFlow?.intent ?? 'signIn')
  }
  views.set(hostKey(owner), { snapshot, notes, view })
  return view
}

export function subscribeAntigravityChatSignIns(listener: () => void): () => void {
  listeners.add(listener)
  const unsubscribe = signIns.subscribe(listener)
  return () => {
    listeners.delete(listener)
    unsubscribe()
  }
}

export function readAntigravityChatSignInSnapshot(
  owner: RuntimeClientTarget
): RevisionedHostSnapshot<AntigravityChatSignInStatus> {
  return signIns.read(owner)
}

/** Monotonic counter per host that bumps on settled sign-in or credential updates. */
export const readAntigravityChatAuthVersion = (owner: RuntimeClientTarget): number =>
  locals.get(hostKey(owner))?.versions.authVersion ?? 0

/** Monotonic counter per host that bumps whenever Antigravity catalogs should re-probe. */
export const readAntigravityChatCatalogVersion = (owner: RuntimeClientTarget): number =>
  locals.get(hostKey(owner))?.versions.catalogVersion ?? 0
