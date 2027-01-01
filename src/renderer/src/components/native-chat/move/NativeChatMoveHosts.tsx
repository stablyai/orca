import { useMemo } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isMoveHost, NativeChatMoveHostsContext } from './native-chat-move-context'

/** Classify paired computers once for the window, even when several chats are mounted. */
export function NativeChatMoveHosts({
  enabled,
  children
}: {
  enabled: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const environments = useAppStoreKeyWhen(enabled, 'runtimeEnvironments', (value) => value, null)
  const hosts = useMemo(
    () => new Set(environments?.filter(isMoveHost).map(({ id }) => id)),
    [environments]
  )
  return <NativeChatMoveHostsContext value={hosts}>{children}</NativeChatMoveHostsContext>
}
