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

/** `unconfirmed`: the reply was lost, an error, or held another value; the row shows what the computer reports now. */
export type HostChatQueueWriteOutcome = 'saved' | 'failed' | 'unconfirmed' | 'unreadable'

type QueueFollowUpsPreference = ReturnType<typeof mobileNativeChatHostPreference>

/** A fresh read, not the retained value: only a report sent after the write can settle it. */
function rereadQueueFollowUps(client: RpcClient, preference: QueueFollowUpsPreference): void {
  invalidateHostSettingsCache(client)
  const answer = preference.beginAnswer('read')
  void nativeChatQueueFollowUpsRead
    .request(hostReadClient(client))
    .then((reply) => {
      const read = nativeChatQueueFollowUpsRead.interpret(reply)
      if (read.accepted && read.value !== null) {
        answer(read.value)
      }
    })
    .catch(() => {
      // Still unverified: the lock stays until the computer reports.
    })
}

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
  /** A write from this or an earlier editor is still in flight. */
  writing: boolean
  write: (next: boolean) => Promise<HostChatQueueWriteOutcome>
  /** Asks the computer for its value again; an unverified write stays locked until it answers. */
  recheck: () => void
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
  const [writing, setWriting] = useState(false)
  const latestWrite = useRef(0)
  const currentPreference = useRef(preference)
  currentPreference.current = preference

  useEffect(() => {
    if (!client || !preference) {
      return undefined
    }
    const settleOnReport = (): void => {
      setPick(null)
      if (!preference.isUnverified()) {
        setUnverified(false)
      }
    }
    // An earlier editor's write may still be unverified.
    const held = preference.isUnverified()
    setUnverified(held)
    setWriting(preference.isWriting())
    if (held) {
      rereadQueueFollowUps(client, preference)
    }
    const stopReports = preference.onReport(settleOnReport)
    const stopUnverified = preference.onUnverified(() => {
      setUnverified(preference.isUnverified())
      setWriting(preference.isWriting())
    })
    return () => {
      stopReports()
      stopUnverified()
    }
  }, [client, preference])

  const write = useCallback(
    async (next: boolean): Promise<HostChatQueueWriteOutcome> => {
      if (!client || !preference) {
        return 'failed'
      }
      // On the shared value, so a successor editor opened before this settles waits for it.
      const endWrite = preference.beginWrite()
      try {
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
        const writeAnswer = preference.beginAnswer('write')
        // A report sent any time after the write began shows the current value, so it settles the write.
        const reportedAfterWrite = preference.reportedSince()
        const markUnverified = (): void => {
          preference.holdUnverified(reportedAfterWrite)
          // A write from a previously selected computer must not lock this one's editor.
          if (currentPreference.current === preference) {
            setUnverified(true)
          }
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
            // Another editor's value may have replaced this pick before the host replied.
            return preference.getReportedSnapshot() === next ? 'saved' : 'unconfirmed'
          }
          // A declined answer (another connection) is unconfirmed until the computer reports again.
          setPick(null)
          markUnverified()
          return 'unreadable'
        } catch {
          // A lost reply, or an error the host sent after applying it: reread below.
        }
        // The host may have applied it, so show what it reports instead of asking for a retry.
        try {
          invalidateHostSettingsCache(client)
          const rereadAnswer = preference.beginAnswer('read')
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
      } finally {
        endWrite()
      }
    },
    [client, preference]
  )

  const recheck = useCallback(() => {
    if (client && preference) {
      rereadQueueFollowUps(client, preference)
    }
  }, [client, preference])

  if (reported === null) {
    return { value: null, unverified, writing, write, recheck }
  }
  return { value: pick ?? reported, unverified, writing, write, recheck }
}
