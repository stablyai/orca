import { createContext, useEffect } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { retainNativeChatHostOutage } from '@/runtime/native-chat/status/native-chat-host-outage-latch'

export const NativeChatHostOutageContext = createContext<boolean>(false)

export function NativeChatHostOutageOwner({
  target,
  children
}: {
  target: RuntimeClientTarget
  children: React.ReactNode
}) {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  useEffect(
    () => (environmentId === null ? undefined : retainNativeChatHostOutage(environmentId)),
    [environmentId]
  )
  return <NativeChatHostOutageContext value>{children}</NativeChatHostOutageContext>
}
