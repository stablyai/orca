import type { OrcaAccountAvatarSnapshot } from '#shared/orca-profiles/orca-profiles'
import { connectedAvatarKey } from '#shared/orca-profiles/account-avatar'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'

const listeners = new Set<() => void>()
let snapshot: OrcaAccountAvatarSnapshot | null = null
let request = 0
let stop: (() => void) | undefined

function publish(next: OrcaAccountAvatarSnapshot | null): void {
  snapshot = next
  for (const notify of listeners) {
    notify()
  }
}

export async function refreshAccountAvatar(): Promise<void> {
  const id = ++request
  const key = connectedAvatarKey(useAppStore.getState().orcaProfileAuthStatus)
  if (key !== snapshot?.key) {
    publish(null)
  }
  if (!key || !listeners.size || !window.api.orcaProfiles?.readAvatar) {
    return
  }
  try {
    const next = await window.api.orcaProfiles.readAvatar()
    if (id === request) {
      publish(next?.key === key ? next : null)
    }
  } catch {
    // Keep the last picture for this account until the next read succeeds.
  }
}

export function subscribeOrcaAccountAvatar(onChange: () => void): () => void {
  if (isWebClientLocation()) {
    return () => {}
  }
  listeners.add(onChange)
  if (listeners.size === 1) {
    const refresh = (): void => {
      void refreshAccountAvatar()
    }
    const unsubscribeAuth = subscribeAppStoreKeys(['orcaProfileAuthStatus'], refresh)
    const unsubscribeAvatar = window.api.orcaProfiles?.onAvatarChanged?.(refresh)
    stop = () => {
      unsubscribeAuth()
      unsubscribeAvatar?.()
      request++
      snapshot = null
    }
    refresh()
  }
  return () => {
    listeners.delete(onChange)
    if (!listeners.size) {
      stop?.()
      stop = undefined
    }
  }
}

export function readOrcaAccountAvatar(): OrcaAccountAvatarSnapshot | null {
  return snapshot
}
