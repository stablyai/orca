import { useState, useSyncExternalStore } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const prefix = 'orca:account-avatar:'
const listeners = new Set<() => void>()

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key.startsWith(prefix)) {
      onChange()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
  }
}

function readAvatar(key: string | null): string | null {
  if (!key) {
    return null
  }
  try {
    const value = localStorage.getItem(key)
    return value?.startsWith('data:image/png;base64,') ? value : null
  } catch {
    return null
  }
}

export function useOrcaAccountAvatar(): { key: string | null; src: string | null } {
  const key = useAppStoreKey('orcaProfileAuthStatus', (status) =>
    status?.state === 'connected' && status.cloud?.userId && !isWebClientLocation()
      ? prefix + JSON.stringify([status.signInOrigin, status.cloud.userId])
      : null
  )
  const src = useSyncExternalStore(
    subscribe,
    () => readAvatar(key),
    () => null
  )
  return { key, src }
}

export function saveOrcaAccountAvatar(key: string, src: string | null): void {
  if (src === null) {
    localStorage.removeItem(key)
  } else {
    localStorage.setItem(key, src)
  }
  for (const notify of listeners) {
    notify()
  }
}

export function OrcaAccountAvatar({
  src,
  children
}: {
  src: string | null
  children: React.ReactNode
}): React.JSX.Element {
  const [failed, setFailed] = useState<string | null>(null)
  return src && failed !== src ? (
    <img
      key={src}
      src={src}
      alt=""
      draggable={false}
      className="size-full rounded-full object-cover"
      onError={() => setFailed(src)}
    />
  ) : (
    <>{children}</>
  )
}
