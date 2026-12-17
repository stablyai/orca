import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import {
  mobileNativeChatHostPreference,
  QUEUE_FOLLOW_UPS_PREFERENCE
} from '../session/native-chat/preferences/mobile-native-chat-host-preference'
import {
  nativeChatQueueFollowUpsRead,
  nativeChatQueueFollowUpsWrite
} from '../session/native-chat/preferences/mobile-native-chat-host-preference-operations'
import { hostReadClient } from '../query/host-read-client'
import { invalidateHostSettingsCache } from '../query/host-settings-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'

/** `unconfirmed`: the reply was lost, so the row shows what the computer reports now. */
export type HostChatQueueWriteOutcome = 'saved' | 'failed' | 'unconfirmed' | 'unreadable'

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
  write: (next: boolean) => Promise<HostChatQueueWriteOutcome>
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
    async (next: boolean): Promise<HostChatQueueWriteOutcome> => {
      if (!client || !preference) {
        return 'failed'
      }
      const id = ++latestWrite.current
      const reportsAtStart = reports.current
      // A report or a newer pick since this write started is newer than anything it learns.
      const settled = (): boolean =>
        id === latestWrite.current && reports.current === reportsAtStart
      const showHostValue = (value: boolean): void =>
        setPick(value === preference.getReportedSnapshot() ? null : value)
      setPick(next)
      try {
        const reply = await nativeChatQueueFollowUpsWrite.request(client, {
          nativeChatQueueFollowUps: next
        })
        const verdict = nativeChatQueueFollowUpsWrite.interpret(reply)
        if (!verdict.accepted || verdict.value === null) {
          throw new Error('refused')
        }
        if (settled()) {
          showHostValue(verdict.value)
        } else if (id === latestWrite.current) {
          setPick(null)
        }
        return 'saved'
      } catch (error) {
        if (!isRpcDeliveryUnknown(error)) {
          if (id === latestWrite.current) {
            setPick(null)
          }
          return 'failed'
        }
      }
      // The host may have applied it, so show what it reports instead of asking for a retry.
      try {
        invalidateHostSettingsCache(client)
        const reread = nativeChatQueueFollowUpsRead.interpret(
          await nativeChatQueueFollowUpsRead.request(hostReadClient(client))
        )
        if (reread.accepted && reread.value !== null) {
          if (settled()) {
            showHostValue(reread.value)
          }
          return 'unconfirmed'
        }
      } catch {}
      if (id === latestWrite.current) {
        setPick(null)
      }
      return 'unreadable'
    },
    [client, preference]
  )

  if (reported === null) {
    return { value: null, write }
  }
  return { value: pick ?? reported, write }
}
