import { useCallback, useState, useSyncExternalStore } from 'react'
import { HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import {
  mobileNativeChatHostPreference,
  QUEUE_FOLLOW_UPS_PREFERENCE
} from '../session/native-chat/preferences/mobile-native-chat-host-preference'
import { nativeChatQueueFollowUpsWrite } from '../session/native-chat/preferences/mobile-native-chat-host-preference-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const unreported = (): boolean | null => null
const noSubscription = (): (() => void) => () => {}

/**
 * The computer's "Queue follow-ups" value, read from the same live projection the chat uses.
 * Null hides the row: the host doesn't report it, or doesn't accept it in settings.update.
 */
export function useHostChatQueueFollowUps(
  client: RpcClient | null,
  hostCapabilities: readonly string[]
): {
  value: boolean | null
  write: (next: boolean) => Promise<boolean>
} {
  const accepts = hostCapabilities.includes(HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY)
  const preference =
    client && accepts ? mobileNativeChatHostPreference(client, QUEUE_FOLLOW_UPS_PREFERENCE) : null
  const reported = useSyncExternalStore(
    preference?.subscribe ?? noSubscription,
    preference?.getReportedSnapshot ?? unreported,
    unreported
  )
  // A pending pick stands only until the host reports a different value than the one it was made against.
  const [optimistic, setOptimistic] = useState<{ value: boolean; against: boolean | null } | null>(
    null
  )

  const write = useCallback(
    async (next: boolean): Promise<boolean> => {
      if (!client || !preference) {
        return false
      }
      const against = preference.getReportedSnapshot()
      setOptimistic({ value: next, against })
      try {
        const reply = await nativeChatQueueFollowUpsWrite.request(client, {
          nativeChatQueueFollowUps: next
        })
        const verdict = nativeChatQueueFollowUpsWrite.interpret(reply)
        if (!verdict.accepted || verdict.value === null) {
          throw new Error('refused')
        }
        setOptimistic({ value: verdict.value, against: preference.getReportedSnapshot() })
        return true
      } catch {
        setOptimistic(null)
        return false
      }
    },
    [client, preference]
  )

  if (reported === null) {
    return { value: null, write }
  }
  return { value: optimistic?.against === reported ? optimistic.value : reported, write }
}
