import { useState, useSyncExternalStore } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  orcaAccountAvatarKey,
  readOrcaAccountAvatar,
  subscribeOrcaAccountAvatar
} from '@/store/slices/orca-profiles/orca-account-avatar-storage'

export function useOrcaAccountAvatar(): { key: string | null; src: string | null } {
  const key = useAppStoreKey('orcaProfileAuthStatus', (status) =>
    isWebClientLocation() ? null : orcaAccountAvatarKey(status)
  )
  const src = useSyncExternalStore(
    subscribeOrcaAccountAvatar,
    () => readOrcaAccountAvatar(key),
    () => null
  )
  return { key, src }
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
