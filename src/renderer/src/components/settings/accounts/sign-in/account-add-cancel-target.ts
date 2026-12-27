import { useSyncExternalStore } from 'react'
import type { LocalAccountRuntime } from '@/lib/provider-accounts/account-runtime-label'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cancelHostAccountSignIn } from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { isLostHostAnswer } from '@/runtime/provider-accounts/sign-in/host-sign-in-lost-answers'
import type { HostAccountSignInProvider } from '../../../../../../shared/agent-accounts/host-account-sign-in-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'
import { errorMessage } from '../../../../../../shared/errors/error-message'

type Addition = { target: RuntimeClientTarget; runtime: LocalAccountRuntime; url: string | null }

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
  run: (receive: (url: string) => void) => Promise<T>
): Promise<T> {
  let addition: Addition = { target, runtime, url: null }
  additions.set(provider, addition)
  listeners.notify()
  try {
    return await run((url) => {
      if (additions.get(provider) !== addition) {
        return
      }
      addition = { ...addition, url }
      additions.set(provider, addition)
      listeners.notify()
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

export function cancelAccountAddition(
  provider: HostAccountSignInProvider,
  cancelLocal: () => Promise<unknown>
): Promise<unknown> {
  const target = additions.get(provider)?.target
  return target?.kind === 'environment'
    ? cancelHostAccountSignIn(target, provider).catch(showHostCancelFailure)
    : cancelLocal()
}
