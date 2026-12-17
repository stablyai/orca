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
  /** A write's reply and reread were both lost; true until the computer next reports the value. */
  unverified: boolean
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
  // The latest pick shows until the host reports, even an unchanged value; a report always wins.
  const [pick, setPick] = useState<boolean | null>(null)
  const [unverified, setUnverified] = useState(false)
  const latestWrite = useRef(0)
  // Only a current-connection report sent after the unverified write began clears the lock; any
  // report from a replacement preference is fresh, so it clears it too.
  const verifiedBy = useRef<{ owner: object; reportedAfterWrite: () => boolean } | null>(null)

  useEffect(() => {
    if (!preference) {
      return undefined
    }
    const settleOnReport = (): void => {
      // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: settles against the host's report stream, an external system.
      setPick(null)
      const pending = verifiedBy.current
      if (!pending || pending.owner !== preference || pending.reportedAfterWrite()) {
        verifiedBy.current = null
        // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: settles against the host's report stream, an external system.
        setUnverified(false)
      }
    }
    // A report that arrived while this screen was out of focus had no listener to settle it.
    if (verifiedBy.current?.owner === preference && verifiedBy.current.reportedAfterWrite()) {
      settleOnReport()
    }
    return preference.onReport(settleOnReport)
  }, [preference])

  const write = useCallback(
    async (next: boolean): Promise<HostChatQueueWriteOutcome> => {
      if (!client || !preference) {
        return 'failed'
      }
      const id = ++latestWrite.current
      // Open chats read the shared value, so the host's answer goes there, not only to this row.
      // An answer the shared value declined (another connection) keeps the pick until a report.
      const settle = (answer: (value: boolean) => boolean, value: boolean | null): boolean => {
        if (id !== latestWrite.current) {
          return true
        }
        const shown = value !== null && answer(value)
        if (value === null || shown) {
          setPick(null)
        }
        return shown
      }
      const writeAnswer = preference.beginAnswer()
      // A report sent any time after the write began shows the current value, so it settles the write.
      const reportedAfterWrite = preference.reportedSince()
      const markUnverified = (): void => {
        verifiedBy.current = { owner: preference, reportedAfterWrite }
        setUnverified(true)
      }
      setPick(next)
      try {
        const reply = await nativeChatQueueFollowUpsWrite.request(client, {
          nativeChatQueueFollowUps: next
        })
        const verdict = nativeChatQueueFollowUpsWrite.interpret(reply)
        if (!verdict.accepted || verdict.value === null) {
          throw new Error('refused')
        }
        // A cached pre-write read must not answer a reread while the change stream is down.
        invalidateHostSettingsCache(client)
        if (settle(writeAnswer, verdict.value)) {
          return 'saved'
        }
        // A declined answer (another connection) is unconfirmed until the computer reports again.
        setPick(null)
        markUnverified()
        return 'unreadable'
      } catch (error) {
        if (!isRpcDeliveryUnknown(error)) {
          settle(writeAnswer, null)
          return 'failed'
        }
      }
      // The host may have applied it, so show what it reports instead of asking for a retry.
      try {
        invalidateHostSettingsCache(client)
        const rereadAnswer = preference.beginAnswer()
        const reread = nativeChatQueueFollowUpsRead.interpret(
          await nativeChatQueueFollowUpsRead.request(hostReadClient(client))
        )
        // A reread the shared value declined shows nothing, so verification stays pending.
        if (reread.accepted && reread.value !== null && settle(rereadAnswer, reread.value)) {
          return 'unconfirmed'
        }
      } catch {
        // Unreadable: the row falls back to the computer's last report below.
      }
      settle(writeAnswer, null)
      if (reportedAfterWrite()) {
        return 'unconfirmed'
      }
      if (id === latestWrite.current) {
        markUnverified()
      }
      return 'unreadable'
    },
    [client, preference]
  )

  if (reported === null) {
    return { value: null, unverified, write }
  }
  return { value: pick ?? reported, unverified, write }
}
