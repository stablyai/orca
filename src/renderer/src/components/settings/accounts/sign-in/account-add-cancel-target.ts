import { useSyncExternalStore } from 'react'
import type { LocalAccountRuntime } from '@/lib/provider-accounts/account-runtime-label'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cancelHostAccountSignIn } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { isLostHostAnswer } from '@/runtime/provider-accounts/sign-in/host-sign-in-lost-answers'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createListenerSet } from '#shared/collections/listener-set'
import { errorMessage } from '#shared/errors/error-message'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '#shared/agent-accounts/codex/codex-auth-errors'
import type { MissingProgramRun } from './missing-program-sign-in'

type Addition = {
  target: RuntimeClientTarget
  runtime: LocalAccountRuntime
  url: string | null
  /** Set while the program the sign-in needs is being fetched, which leaving the page ends. */
  program: MissingProgramRun | null
  stop: AbortController
}

type AdditionProgress = {
  receive: (url: string) => void
  showProgram: (run: MissingProgramRun) => void
  /** Aborted by Cancel, or by leaving the page, while the program is being fetched. */
  signal: AbortSignal
}

// Login outlives Settings. Keep the link and Cancel bound to the initiating host and runtime.
const additions = new Map<HostAccountSignInProvider, Addition>()
const listeners = createListenerSet()

export function useAccountAddition(provider: HostAccountSignInProvider) {
  return useSyncExternalStore(listeners.subscribe, () => additions.get(provider))
}

export async function trackAccountAddition<T>(
  provider: HostAccountSignInProvider,
  target: RuntimeClientTarget,
  runtime: LocalAccountRuntime,
  run: (progress: AdditionProgress) => Promise<T>
): Promise<T> {
  let addition: Addition = {
    target,
    runtime,
    url: null,
    program: null,
    stop: new AbortController()
  }
  additions.set(provider, addition)
  listeners.notify()
  const update = (change: Partial<Addition>) => {
    if (additions.get(provider) !== addition) {
      return
    }
    addition = { ...addition, ...change }
    additions.set(provider, addition)
    listeners.notify()
  }
  try {
    return await run({
      // The link means the program was found.
      receive: (url) => update({ url, program: null }),
      showProgram: (program) => update({ program: program.step ? program : null }),
      signal: addition.stop.signal
    })
  } finally {
    if (additions.get(provider) === addition) {
      additions.delete(provider)
      listeners.notify()
    }
  }
}

/** A Cancel the server could not be told about yet; the sign-in keeps asking it to stop. */
export function showHostCancelFailure(error: unknown): void {
  // Only lost replies need warning; refusals mean the flow already ended and the pane explains it.
  if (!isLostHostAnswer(error)) {
    return
  }
  toast.error(
    translate('accounts.hostSignIn.cancelFailed', 'Could not reach the server to cancel yet.'),
    { description: errorMessage(error) }
  )
}

/** Ends an Add that is still fetching its program, so no browser opens later. */
export function stopFetchingProgram(provider: HostAccountSignInProvider): boolean {
  const addition = additions.get(provider)
  if (!addition?.program) {
    return false
  }
  addition.stop.abort(
    new Error(
      provider === 'codex' ? CODEX_LOGIN_CANCELLED_MESSAGE : 'Claude sign-in was cancelled.'
    )
  )
  return true
}

export function cancelAccountAddition(
  provider: HostAccountSignInProvider,
  cancelLocal: () => Promise<unknown>
): Promise<unknown> {
  const addition = additions.get(provider)
  if (stopFetchingProgram(provider)) {
    return cancelLocal()
  }
  const target = addition?.target
  return target?.kind === 'environment'
    ? cancelHostAccountSignIn(target, provider).catch(showHostCancelFailure)
    : cancelLocal()
}
