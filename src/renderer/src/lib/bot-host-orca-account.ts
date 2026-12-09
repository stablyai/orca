// Each bot host's own Orca sign-in as that host reports it (`orcaAccount.*`), and the one
// "Sign <server> in to Orca" per host: the host starts an approve-in-browser sign-in, this window
// opens its page where that host's own pages open, and the host finishes on its own.
import { useEffect, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  isOrcaAccountApprovalPrompt,
  type OrcaAccountApprovalPrompt,
  type OrcaAccountServerStatus,
  type OrcaAccountSignInStatus
} from '../../../shared/orca-account-server-sign-in'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { botHostTarget, type BotRef } from './bot-hosts'
import { recomputeOn } from './recompute-on'
import {
  botHostUpdateRequiredError,
  ensureBotHostApprovalPrompt
} from './bot-host-orca-account-browser'
import { refreshBotHost } from './bot-host-refresh'
import { onBotsChanged } from './bots-changed-window-event'
import { botHostGeneration, onBotHostCameBack } from './bot-host-link-read'

/** The host's sign-in from this window: none, its page waiting on approval, or why it stopped. */
export type BotHostSignInView =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting'; prompt: OrcaAccountApprovalPrompt }
  | { phase: 'failed'; error: string }

type HostEntry = {
  status: OrcaAccountServerStatus | null
  // A read has finished, so a null status means unknown rather than not read yet.
  settled: boolean
  reading: Promise<boolean> | null
  signIn: BotHostSignInView
  // The flow this window started; a newer start or a cancel replaces it.
  flowId: string | null
  // Bumped on start/cancel so a start reply arriving after cancel is cancelled instead of followed.
  startAttempt: number
}

// The wait answers when the flow changes; past this a paired call ends and the wait asks again.
const WAIT_TIMEOUT_MS = 60_000
const RETRY_MS = 2_000
const IDLE: BotHostSignInView = { phase: 'idle' }

const hosts = new Map<ExecutionHostId, HostEntry>()
const listeners = new Set<() => void>()
// Bumped on every change, so a view over several hosts re-reads them together.
let version = 0

function entryOf(hostId: ExecutionHostId): HostEntry {
  let entry = hosts.get(hostId)
  if (!entry) {
    entry = {
      status: null,
      settled: false,
      reading: null,
      signIn: IDLE,
      flowId: null,
      startAttempt: 0
    }
    hosts.set(hostId, entry)
  }
  return entry
}

function notify(): void {
  version++
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Reads the host's sign-in again; an older Orca without `orcaAccount.status` reads as unknown. */
export function refreshBotHostOrcaAccount(
  hostId: ExecutionHostId,
  { fresh = false, signal }: { fresh?: boolean; signal?: AbortSignal } = {}
): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve()
  }
  const entry = entryOf(hostId)
  if (entry.reading) {
    return entry.reading.then((completed) =>
      fresh || !completed ? refreshBotHostOrcaAccount(hostId, { signal }) : undefined
    )
  }
  // A read sent before the host came back answers for a host that may have changed: dropped.
  const generation = botHostGeneration(hostId)
  const current = (): boolean => botHostGeneration(hostId) === generation
  const reading = callRuntimeRpc<OrcaAccountServerStatus>(
    botHostTarget(hostId),
    'orcaAccount.status',
    undefined,
    { admissionSignal: signal }
  )
    .then(
      (status) => {
        if (current()) {
          entry.status = status
          entry.settled = true
        }
        return true
      },
      () => {
        if (signal?.aborted) {
          return false
        }
        if (current()) {
          entry.status = null
          entry.settled = true
        }
        return true
      }
    )
    .finally(() => {
      if (!current()) {
        return
      }
      entry.reading = null
      notify()
    })
  entry.reading = reading
  // A view that must not act on the last read waits for this one.
  notify()
  return reading.then(() => undefined)
}

// Back from away: its last read is unproven until one sent since lands, and one still out is dropped.
onBotHostCameBack((hostId) => {
  const entry = hosts.get(hostId)
  if (!entry) {
    return
  }
  entry.reading = null
  entry.settled = false
  notify()
})

const noSubscribe = (): (() => void) => () => {}

/** The host's Orca sign-in, read when shown and again when its bots change (a sign-in change re-lists them).
 *  `read` false: none is read or followed, and it is null. */
export function useBotHostOrcaAccount(
  hostId: ExecutionHostId,
  read = true
): OrcaAccountServerStatus | null {
  const status = useSyncExternalStore(read ? subscribe : noSubscribe, () =>
    read ? (hosts.get(hostId)?.status ?? null) : null
  )
  useEffect(() => {
    if (!read) {
      return
    }
    void refreshBotHostOrcaAccount(hostId)
    return onBotsChanged(() => void refreshBotHostOrcaAccount(hostId), hostId, {
      kinds: ['settings', 'bot']
    })
  }, [hostId, read])
  return status
}

/** Whether a read of the host's sign-in is under way: until it lands, the last read may be stale. */
export function useBotHostOrcaAccountReading(hostId: ExecutionHostId): boolean {
  return useSyncExternalStore(subscribe, () => hosts.get(hostId)?.reading != null)
}

/** Whether the host's sign-in has been read at least once; before that its status is null for want of a read. */
export function useBotHostOrcaAccountSettled(hostId: ExecutionHostId): boolean {
  return useSyncExternalStore(subscribe, () => hosts.get(hostId)?.settled ?? false)
}

/** Whether the host runs as this window's own Orca account; this app's own bots always do. */
export function useBotHostOnOwnAccount(hostId: ExecutionHostId): boolean {
  const account = useBotHostOrcaAccount(hostId)
  const ownEmail = useAppStore((state) => state.orcaProfileAuthStatus?.cloud?.email ?? null)
  return hostId === LOCAL_EXECUTION_HOST_ID || isSameAccount(account, ownEmail)
}

function isSameAccount(account: OrcaAccountServerStatus | null, ownEmail: string | null): boolean {
  return account?.state === 'signed-in' && !!account.email && account.email === ownEmail
}

/** The account both computers just reported. Older hosts do not report a user ID. */
export async function readSharedBotHostAccount(
  hostId: ExecutionHostId,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted || hostId === LOCAL_EXECUTION_HOST_ID || isPairedWebClientWindow()) {
    return null
  }
  const generation = botHostGeneration(hostId)
  const before = useAppStore.getState().orcaProfileAuthStatus
  const own = await window.api.orcaProfiles?.authStatus().catch(() => null)
  if (own?.state !== 'connected' || !own.cloud?.userId) {
    return null
  }
  const userId = own.cloud.userId
  await refreshBotHostOrcaAccount(hostId, { fresh: true, signal })
  const after = useAppStore.getState().orcaProfileAuthStatus
  const host = hosts.get(hostId)?.status
  return !signal?.aborted &&
    generation === botHostGeneration(hostId) &&
    host?.state === 'signed-in' &&
    host.userId === userId &&
    (before === after ||
      (after?.state === 'connected' &&
        own.activeProfileId === after.activeProfileId &&
        after.cloud?.userId === userId))
    ? userId
    : null
}

/** The last read of several hosts' sign-ins, in order; each host's own `useBotHostOrcaAccount` reads it. */
export function useBotHostOrcaAccounts(
  hostIds: readonly ExecutionHostId[]
): (OrcaAccountServerStatus | null)[] {
  const seen = useSyncExternalStore(subscribe, () => version)
  return recomputeOn([seen], () => hostIds.map((hostId) => hosts.get(hostId)?.status ?? null))
}

export function useBotHostSignIn(hostId: ExecutionHostId): BotHostSignInView {
  return useSyncExternalStore(subscribe, () => hosts.get(hostId)?.signIn ?? IDLE)
}

function setSignIn(hostId: ExecutionHostId, view: BotHostSignInView): void {
  entryOf(hostId).signIn = view
  notify()
}

/**
 * "Sign <server> in to Orca" / "Sign <server> in again": any account; Orca Cloud's page warns
 * before it moves the host to another one. `bot` lends its workspace for the host's page.
 * A host that is still signed in locally is re-authenticated with switch. A plain start is
 * refused while one is signed in.
 */
export async function startBotHostSignIn(hostId: ExecutionHostId, bot?: BotRef): Promise<void> {
  const entry = entryOf(hostId)
  const attempt = ++entry.startAttempt
  const switchAccount = entry.status?.state === 'signed-in'
  setSignIn(hostId, { phase: 'starting' })
  let flow: OrcaAccountSignInStatus
  try {
    flow = await callRuntimeRpc<OrcaAccountSignInStatus>(
      botHostTarget(hostId),
      'orcaAccount.signIn.start',
      { approveInBrowser: true, switchAccount }
    )
  } catch (error) {
    if (entry.startAttempt === attempt) {
      setSignIn(hostId, { phase: 'failed', error: messageOf(error) })
    }
    return
  }
  if (entry.startAttempt !== attempt) {
    if (entry.signIn.phase !== 'starting' && flow.flowId !== entry.flowId) {
      void callRuntimeRpc(botHostTarget(hostId), 'orcaAccount.signIn.cancel', {
        flowId: flow.flowId
      }).catch(() => undefined)
    }
    return
  }
  entry.flowId = flow.flowId
  await follow(hostId, flow, bot)
}

/** Follows the host's flow until it settles, opening its page once it has one. */
async function follow(
  hostId: ExecutionHostId,
  from: OrcaAccountSignInStatus,
  bot: BotRef | undefined
): Promise<void> {
  const entry = entryOf(hostId)
  let flow = from
  let opened = false
  while (entry.flowId === flow.flowId) {
    if (flow.phase === 'signedIn') {
      entry.flowId = null
      setSignIn(hostId, IDLE)
      await Promise.all([refreshBotHostOrcaAccount(hostId), refreshBotHost(hostId)])
      return
    }
    if (flow.phase === 'failed' || flow.phase === 'cancelled') {
      entry.flowId = null
      setSignIn(
        hostId,
        flow.phase === 'failed' ? { phase: 'failed', error: flow.error ?? '' } : IDLE
      )
      void refreshBotHostOrcaAccount(hostId)
      return
    }
    if (flow.phase === 'waiting' && flow.prompt && !isOrcaAccountApprovalPrompt(flow.prompt)) {
      cancelBotHostSignIn(hostId)
      setSignIn(hostId, { phase: 'failed', error: botHostUpdateRequiredError(hostId) })
      return
    }
    if (flow.phase === 'waiting' && isOrcaAccountApprovalPrompt(flow.prompt)) {
      const result = ensureBotHostApprovalPrompt(hostId, flow.prompt.verificationUrl, bot, opened)
      opened = true
      if (!result.ok) {
        cancelBotHostSignIn(hostId)
        if (result.error) {
          setSignIn(hostId, { phase: 'failed', error: result.error })
        }
        return
      }
      setSignIn(hostId, { phase: 'waiting', prompt: flow.prompt })
    }
    const next = await callRuntimeRpc<OrcaAccountSignInStatus>(
      botHostTarget(hostId),
      'orcaAccount.signIn.wait',
      { flowId: flow.flowId, afterRevision: flow.revision },
      { timeoutMs: WAIT_TIMEOUT_MS }
    ).catch(() => null)
    if (next) {
      flow = next
    } else {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}

/** Stops waiting here and ends the host's flow; the browser page is left as is. */
export function cancelBotHostSignIn(hostId: ExecutionHostId): void {
  const entry = entryOf(hostId)
  entry.startAttempt += 1
  const { flowId } = entry
  entry.flowId = null
  setSignIn(hostId, IDLE)
  if (flowId) {
    void callRuntimeRpc(botHostTarget(hostId), 'orcaAccount.signIn.cancel', { flowId }).catch(
      () => undefined
    )
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
