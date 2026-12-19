import { useSyncExternalStore } from 'react'
import type { LocalAccountRuntime } from '@/lib/provider-accounts/account-runtime-label'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cancelHostAccountSignIn } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { isLostHostAnswer } from '@/runtime/provider-accounts/sign-in/host-sign-in-lost-answers'
import type { HostAccountSignInProvider } from '../../../../../../shared/agent-accounts/host-account-sign-in-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type Addition = {
  target: RuntimeClientTarget
  runtime: LocalAccountRuntime
  url: string | null
  requestId?: string
}

// Login outlives Settings. Keep the link and Cancel bound to the initiating host and runtime.
const additions = new Map<HostAccountSignInProvider, Addition>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAccountAddition(provider: HostAccountSignInProvider) {
  return useSyncExternalStore(subscribe, () => additions.get(provider))
}

export async function trackAccountAddition<T>(
  provider: HostAccountSignInProvider,
  target: RuntimeClientTarget,
  runtime: LocalAccountRuntime,
  run: (receive: (url: string) => void) => Promise<T>,
  requestId?: string
): Promise<T> {
  let addition: Addition = { target, runtime, url: null, requestId }
  additions.set(provider, addition)
  listeners.forEach((listener) => listener())
  try {
    return await run((url) => {
      if (additions.get(provider) !== addition) {
        return
      }
      addition = { ...addition, url }
      additions.set(provider, addition)
      listeners.forEach((listener) => listener())
    })
  } finally {
    if (additions.get(provider) === addition) {
      additions.delete(provider)
      listeners.forEach((listener) => listener())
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
    { description: error instanceof Error ? error.message : String(error) }
  )
}

export function cancelAccountAddition(
  provider: HostAccountSignInProvider,
  cancelLocal: (requestId?: string) => Promise<unknown>
): Promise<unknown> {
  const addition = additions.get(provider)
  if (!addition) {
    return Promise.resolve(false)
  }
  return addition.target.kind === 'environment'
    ? cancelHostAccountSignIn(addition.target, provider).catch(showHostCancelFailure)
    : cancelLocal(addition.requestId)
}
