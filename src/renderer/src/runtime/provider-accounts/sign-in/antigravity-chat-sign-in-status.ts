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
      local.opens = null
      local.versions.lastSettled = null
      local.retrySignInAgain = false
      note(local, NO_NOTES)
    }
  }
})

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
    if (ticket === local.starts) {
      const current = observed(owner)
      if (
        current?.runtimeId !== undefined &&
        current.runtimeId !== attempt.previousRuntime &&
        current.runtimeId !== _meta.runtimeId
      ) {
        note(local, { attempt: null })
        return null
      }
      local.retrySignInAgain =
        result.flowId === attempt.previousFlow ? local.retrySignInAgain : repeat
      local.opens =
        options.openBrowser !== false && !options.signal?.aborted && local.observers > 0
          ? result.flowId
          : null
      note(local, {
        attempt: {
          ...attempt,
          previousRuntime: attempt.previousRuntime ?? current?.runtimeId,
          accepted: { flowId: result.flowId, runtimeId: _meta.runtimeId },
          ...(result.status ? { receipt: { ...result.status, runtimeId: _meta.runtimeId } } : {})
        }
      })
      if (options.signal?.aborted) {
        // The dialog closed before Start returned its id. Never cancel a newer flow.
        await cancelAntigravityChatSignIn(owner, result.flowId)
        return null
      }
      openStartedLinks()
      return result.flowId
    }
  } catch (cause) {
    if (ticket === local.starts) {
      const patch = startRejectionNotesPatch(local.notes, observed(owner), intent, message(cause))
      if (options.signal?.aborted) {
        note(local, { attempt: null })
      } else if (patch) {
        note(local, patch)
      }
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
