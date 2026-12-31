import type { ReactNode } from 'react'
import { useRouter } from 'expo-router'
import type { HostProfile } from '../host-catalog/host-profile'

/** Opens a computer's artifacts. In the app they are a screen, so that an artifact can slide in over them. */
export function useArtifactLibraryFrame(): {
  open: (host: HostProfile) => void
  frame: ReactNode
} {
  const router = useRouter()
  return {
    open: ({ id }) => router.push({ pathname: '/artifacts', params: { hostId: id } }),
    frame: null
  }
}
