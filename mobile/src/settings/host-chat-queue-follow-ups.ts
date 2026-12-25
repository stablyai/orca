import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import {
  mobileNativeChatHostPreference,
  QUEUE_FOLLOW_UPS_PREFERENCE
} from '../session/native-chat/preferences/mobile-native-chat-host-preference'
import { nativeChatQueueFollowUpsWrite } from '../session/native-chat/preferences/mobile-native-chat-host-preference-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'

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
  /** Null once saved; 'unconfirmed' when the reply was lost, so the host may have saved it. */
  write: (next: boolean) => Promise<'failed' | 'unconfirmed' | null>
} {
  const accepts = hostCapabilities.includes(HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY)
  const preference =
    client && accepts ? mobileNativeChatHostPreference(client, QUEUE_FOLLOW_UPS_PREFERENCE) : null
  const reported = useSyncExternalStore(
    preference?.subscribe ?? noSubscription,
    preference?.getReportedSnapshot ?? unreported,
    unreported
  )
  // The latest pick shows until the host reports any change; a report always wins over it.
  const [pick, setPick] = useState<boolean | null>(null)
  const reports = useRef(0)
  const latestWrite = useRef(0)

  useEffect(() => {
    if (!preference) {
      return
    }
    return preference.subscribe(() => {
      reports.current += 1
      setPick(null)
    })
  }, [preference])

  const write = useCallback(
    async (next: boolean): Promise<'failed' | 'unconfirmed' | null> => {
      if (!client || !preference) {
        return 'failed'
      }
      const id = ++latestWrite.current
      const reportsAtStart = reports.current
      setPick(next)
      try {
        const reply = await nativeChatQueueFollowUpsWrite.request(client, {
          nativeChatQueueFollowUps: next
        })
        const verdict = nativeChatQueueFollowUpsWrite.interpret(reply)
        if (!verdict.accepted || verdict.value === null) {
          throw new Error('refused')
        }
        if (id === latestWrite.current) {
          const hostReported =
            reports.current !== reportsAtStart || verdict.value === preference.getReportedSnapshot()
          setPick(hostReported ? null : verdict.value)
        }
        return null
      } catch (error) {
        if (id === latestWrite.current) {
          setPick(null)
        }
        return isRpcDeliveryUnknown(error) ? 'unconfirmed' : 'failed'
      }
    },
    [client, preference]
  )

  if (reported === null) {
    return { value: null, write }
  }
  return { value: pick ?? reported, write }
}
