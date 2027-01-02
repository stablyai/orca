import { useState, useSyncExternalStore } from 'react'
import { connectedAvatarKey } from '#shared/orca-profiles/account-avatar'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readOrcaAccountAvatar,
  subscribeOrcaAccountAvatar
} from '@/store/slices/orca-profiles/orca-account-avatar-storage'

export function useOrcaAccountAvatar(): {
  key: string | null
  version: string | null
  src: string | null
} {
  const key = useAppStoreKey('orcaProfileAuthStatus', connectedAvatarKey)
  const snapshot = useSyncExternalStore(
    subscribeOrcaAccountAvatar,
    readOrcaAccountAvatar,
    () => null
  )
  return snapshot && snapshot.key === key ? snapshot : { key: null, version: null, src: null }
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
