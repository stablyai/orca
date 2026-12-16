import type {
  AntigravityChatAuth,
  AntigravityChatSignInIntent,
  AntigravityChatSignInState,
  AntigravityChatSignInStartResult,
  AntigravityChatSignInStatus
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
  retryIntent: AntigravityChatSignInIntent
}

type HostStatus = AntigravityChatSignInStatus & { runtimeId?: string }

type Notes = Pick<AntigravityChatSignInView, 'error' | 'openFailed'> & {
  /** An ended flow that described agy's previous login, hidden until another flow replaces it. */
  dismissedFlow?: string | null
  attempt: {
    intent: AntigravityChatSignInIntent
    previousFlow: string | null | undefined
    previousRuntime: string | undefined
    accepted?: { flowId: string; runtimeId: string }
    receipt?: HostStatus
  } | null
}
type Local = {
  owner: RuntimeClientTarget
  observers: number
  /** The flow this client started while shown, whose link it opens once. */
  opens: string | null
  starts: number
  /** Settled sign-in and catalog-refresh counters per host. */
  versions: AntigravityAuthVersions
  notes: Notes
}

const NO_NOTES: Notes = { error: null, openFailed: false, attempt: null, dismissedFlow: null }

const endedFlowKey = (flow: AntigravityChatSignInState | null | undefined): string | null =>
  flow && (flow.phase === 'failed' || flow.phase === 'cancelled' || flow.phase === 'expired')
    ? `${flow.flowId ?? ''}|${flow.phase}|${flow.error ?? ''}`
    : null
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
  const attempt = local.notes.attempt
  const state = observed(local.owner)
  if (!attempt || !state) {
    return
  }
  const receipt = attempt.receipt
  const displaced =
    attempt.accepted &&
    state.runtimeId !== undefined &&
    state.runtimeId !== attempt.accepted.runtimeId &&
    state.runtimeId !== attempt.previousRuntime
  const incorporated = receipt
    ? state.runtimeId === receipt.runtimeId && state.revision >= receipt.revision
    : state.flow?.flowId &&
      (state.flow.flowId === attempt.accepted?.flowId || state.flow.flowId !== attempt.previousFlow)
  if (displaced || incorporated) {
    local.notes = { ...local.notes, attempt: null }
  }
}

function localFor(owner: RuntimeClientTarget): Local {
  let local = locals.get(hostKey(owner))
  if (!local) {
    local = {
      owner,
      observers: 0,
      opens: null,
      starts: 0,
      versions: initialAntigravityAuthVersions(),
      notes: NO_NOTES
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

/** Opens the link of a flow this client started, once, when the host first shows it. */
function openStartedLinks(): void {
  for (const local of locals.values()) {
    const flow = flowOf(local.owner)
    if (local.opens && flow?.flowId === local.opens && flow.phase === 'waiting' && flow.url) {
      const { flowId } = flow
      local.opens = null
      if (local.owner.kind === 'local' && !isWebClientLocation() && flow.hostOpenedBrowser) {
        continue
      }
      void window.api.shell.openUrl(flow.url).catch(() => {
        if (flowOf(local.owner)?.flowId === flowId) {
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
      local.opens = null
      local.versions.lastSettled = null
      note(local, NO_NOTES)
    }
  }
})

/** Starts a sign-in on the host, or rejoins this client's running one; the host's status shows it. */
export async function startAntigravityChatSignIn(
  owner: RuntimeClientTarget,
  intent: AntigravityChatSignInIntent
): Promise<void> {
  const local = localFor(owner)
  const ticket = ++local.starts
  const baseline = stateFor(owner)
  const attempt = {
    intent,
    previousFlow: baseline?.flow?.flowId,
    previousRuntime: baseline?.runtimeId
  }
  note(local, { ...NO_NOTES, attempt })
  try {
    const { result, _meta } = await callAntigravityChatSignIn<AntigravityChatSignInStartResult>(
      owner,
      'Start',
      { intent }
    )
    if (ticket === local.starts) {
      const current = observed(owner)
      if (
        current?.runtimeId !== undefined &&
        current.runtimeId !== attempt.previousRuntime &&
        current.runtimeId !== _meta.runtimeId
      ) {
        note(local, { attempt: null })
        return
      }
      local.opens = local.observers > 0 ? result.flowId : null
      note(local, {
        attempt: {
          ...attempt,
          previousRuntime: attempt.previousRuntime ?? current?.runtimeId,
          accepted: { flowId: result.flowId, runtimeId: _meta.runtimeId },
          ...(result.status ? { receipt: { ...result.status, runtimeId: _meta.runtimeId } } : {})
        }
      })
      openStartedLinks()
    }
  } catch (cause) {
    if (ticket === local.starts) {
      note(local, { error: message(cause) })
    }
  }
}

/** Drops a start error, and an ended flow's failure, that described agy's previous login. */
export function clearAntigravityChatSignInError(owner: RuntimeClientTarget): void {
  const local = localFor(owner)
  const dismissedFlow = endedFlowKey(stateFor(owner)?.flow) ?? local.notes.dismissedFlow ?? null
  if (local.notes.error !== null || dismissedFlow !== (local.notes.dismissedFlow ?? null)) {
    note(local, { error: null, dismissedFlow })
  }
}

/** Only the client that started a flow is told its id, so only it can cancel or complete it. */
const ownFlowId = (owner: RuntimeClientTarget): string | null => flowOf(owner)?.flowId ?? null

export async function cancelAntigravityChatSignIn(owner: RuntimeClientTarget): Promise<void> {
  const flowId = ownFlowId(owner)
  if (flowId) {
    await callAntigravityChatSignIn(owner, 'Cancel', { flowId }).catch((cause: unknown) =>
      note(localFor(owner), { error: message(cause) })
    )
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
  const view = {
    status: known ? ('known' as const) : snapshot.kind,
    flow: notes.dismissedFlow && endedFlowKey(flow) === notes.dismissedFlow ? null : flow,
    auth: known?.auth ?? 'unknown',
    error: notes.error,
    openFailed: notes.openFailed,
    retryIntent: notes.attempt?.receipt
      ? (notes.attempt.receipt.flow?.intent ?? 'signIn')
      : (notes.attempt?.intent ?? known?.flow?.intent ?? 'signIn')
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

/** Monotonic counter per host that bumps each time this client starts a sign-in attempt. */
export const readAntigravityChatSignInStarts = (owner: RuntimeClientTarget): number =>
  locals.get(hostKey(owner))?.starts ?? 0
