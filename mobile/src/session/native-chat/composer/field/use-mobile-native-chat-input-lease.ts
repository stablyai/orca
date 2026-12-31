import { useCallback, useEffect, useRef, useState } from 'react'
import { nativeChatTurnStatusCopy } from '../../transcript/messages/native-chat-turn-status-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'

export function useMobileNativeChatInputLease(args: {
  activeHandle: string | null
  connected: boolean
}): {
  ready: boolean
  readyRef: { readonly current: boolean }
  lockReason: MobileNativeChatInputLockReason | null
  markReady: (handle: string) => void
  // Report synchronous no-op clears so callers can detect teardown React never observes.
  clear: (handle?: string) => boolean
} {
  const [readyHandles, setReadyHandles] = useState<Set<string>>(new Set())
  // Mirrors the state so `clear` can report synchronously whether it changed anything.
  const readyHandlesRef = useRef(readyHandles)
  const ready = args.activeHandle != null && readyHandles.has(args.activeHandle)
  // Missing acknowledgement proves only pending setup, never ownership by another client.
  const lockReason: MobileNativeChatInputLockReason | null = !args.connected
    ? 'disconnected'
    : ready
      ? null
      : 'waiting'
  const readyRef = useRef(ready)
  readyRef.current = ready
  const replace = useCallback((next: Set<string>) => {
    readyHandlesRef.current = next
    setReadyHandles(next)
  }, [])
  useEffect(() => {
    if (!args.connected && readyHandlesRef.current.size > 0) {
      replace(new Set())
    }
  }, [args.connected, replace])
  const markReady = useCallback(
    (handle: string) => {
      if (readyHandlesRef.current.has(handle)) {
        return
      }
      replace(new Set(readyHandlesRef.current).add(handle))
    },
    [replace]
  )
  const clear = useCallback(
    (handle?: string): boolean => {
      const current = readyHandlesRef.current
      if (handle === undefined) {
        if (current.size === 0) {
          return false
        }
        replace(new Set())
        return true
      }
      if (!current.has(handle)) {
        return false
      }
      const next = new Set(current)
      next.delete(handle)
      replace(next)
      return true
    },
    [replace]
  )
  return {
    ready,
    readyRef,
    lockReason,
    markReady,
    clear
  }
}

const INPUT_LOCK_SETTLE_MS = 600

// A reason shows once it has lasted: a dead PTY's subscribed/end cannot flash the composer enabled, and a
// chat that is back within the settle never says it waits.
export function useSettledMobileNativeChatInputLock(
  reason: MobileNativeChatInputLockReason | null | undefined
): MobileNativeChatInputLockReason | null {
  const raw = reason ?? null
  const [settled, setSettled] = useState<MobileNativeChatInputLockReason | null>(null)
  useEffect(() => {
    if (raw === settled) {
      return
    }
    const timer = setTimeout(() => setSettled(raw), INPUT_LOCK_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [raw, settled])
  return settled
}

export function mobileNativeChatComposerPlaceholder(
  lockReason: MobileNativeChatInputLockReason | null,
  t: Translate,
  afterStop?: 'queue' | 'send'
): string {
  // Offline still takes typing: Send queues, so the usual prompt stays.
  if (lockReason === 'waiting') {
    return t('chat.composerPlaceholder.waitingForTerminal', 'Waiting for terminal…')
  }
  if (afterStop) {
    return afterStop === 'queue'
      ? nativeChatTurnStatusCopy(t).queueAfterStop
      : nativeChatTurnStatusCopy(t).sendAfterStop
  }
  return t('chat.composer.askAnything', 'Ask anything')
}
