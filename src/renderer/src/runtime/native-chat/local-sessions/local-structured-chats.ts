import { useSyncExternalStore } from 'react'
import type { NativeChatDefaultSettings } from '../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store/index'
import { restoreLocalStructuredSessionTabsOnce } from '../../local-structured-session-tabs-sync/inventory-refresh'

// Mirror existing local chats regardless of new-launch settings. Host construction alone proves no chats (history/phone also builds it); only held records justify mirror cost. Browser clients have no own runtime.

let held = false
let pushes = 0
const listeners = new Set<() => void>()
let stopListening: (() => void) | null = null

function setHeld(next: boolean): void {
  if (held === next) {
    return
  }
  held = next
  for (const listener of listeners) {
    listener()
  }
}

function onHeldChanged(next: boolean): void {
  pushes += 1
  setHeld(next)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Why optional: a window without the desktop bridge has no runtime to hold chats.
  const app = typeof window === 'undefined' ? undefined : window.api?.app
  if (!stopListening && app && !isWebClientLocation()) {
    stopListening = app.onStructuredAgentSessionsHeldChanged(onHeldChanged)
    void readLocalStructuredAgentSessionsHeld()
  }
  return () => {
    listeners.delete(listener)
  }
}

/** Asks this machine's runtime whether it holds a structured chat. */
export async function readLocalStructuredAgentSessionsHeld(): Promise<boolean> {
  if (isWebClientLocation()) {
    return false
  }
  const pushesBefore = pushes
  try {
    const answer = (await window.api?.app?.holdsStructuredAgentSessions()) === true
    // A change pushed while the query was in flight is newer than its answer.
    if (pushes === pushesBefore) {
      setHeld(answer)
    }
  } catch {
    // An unanswered query is not an answer; the change event still arrives.
  }
  return held
}

/** This machine's runtime holds a structured chat. */
export function useLocalStructuredAgentSessionsHeld(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => held,
    () => false
  )
}

type StructuredChatSettings = NativeChatDefaultSettings | null

/** Either the default or an explicit exception can open new chats. */
export function newAgentLaunchesMayOpenChats(
  settings: StructuredChatSettings | undefined
): boolean {
  return (
    settings?.agentDefaultSurface === 'chat' ||
    Object.values(settings?.nativeChatProviders ?? {}).some((on) => on === true)
  )
}

function chatsInUse(launchesChats: boolean, holds: boolean): boolean {
  return !isWebClientLocation() && (launchesChats || holds)
}

/** Structured chats can exist on this machine: new launches open them, or the runtime holds some. */
export function useLocalStructuredChatsInUse(): boolean {
  const holds = useLocalStructuredAgentSessionsHeld()
  const launchesChats = useAppStore((state) => newAgentLaunchesMayOpenChats(state.settings))
  return chatsInUse(launchesChats, holds)
}

/** The same answer for one-shot startup work, asked of the host rather than read from the renderer. */
export async function localStructuredChatsInUse(
  settings: StructuredChatSettings | undefined
): Promise<boolean> {
  if (isWebClientLocation()) {
    return false
  }
  return chatsInUse(
    newAgentLaunchesMayOpenChats(settings),
    await readLocalStructuredAgentSessionsHeld()
  )
}

export const STARTUP_STRUCTURED_CHAT_RESTORE_TIMEOUT_MS = 10_000

function raceWithStartupRestoreBudget<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  onBudgetEnded?: () => void
): Promise<T | undefined> {
  if (signal?.aborted) {
    onBudgetEnded?.()
    void work.catch(() => {})
    return Promise.resolve(undefined)
  }
  return new Promise<T | undefined>((resolve, reject) => {
    let settled = false
    const finish = (cb: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', onAbort)
      cb()
    }
    const onAbort = (): void => {
      onBudgetEnded?.()
      finish(() => resolve(undefined))
    }
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      onBudgetEnded?.()
      finish(() => reject(new Error('startup structured chat restore timed out')))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

/**
 * Startup's restore of this machine's chats. Existing chats come back whatever the Chat | CLI
 * choices say; a machine that holds none, or the browser client, runs no session-tab census for them.
 */
export async function restoreLocalStructuredChatsAtStartup(
  settings: StructuredChatSettings | undefined,
  runStep: (restore: () => Promise<void>) => Promise<unknown>,
  signal?: AbortSignal,
  timeoutMs = STARTUP_STRUCTURED_CHAT_RESTORE_TIMEOUT_MS
): Promise<void> {
  if (isWebClientLocation() || signal?.aborted) {
    return
  }
  const restoreAbort = new AbortController()
  const startedAt = Date.now()
  // Non-fatal: a slow or unavailable local runtime (either the held-sessions check or the inventory RPC) must not stall startup hydration or freeze workspaceSession saves while live sync retries.
  try {
    const inUse = await raceWithStartupRestoreBudget(
      localStructuredChatsInUse(settings),
      signal,
      timeoutMs,
      () => restoreAbort.abort()
    )
    if (!inUse || signal?.aborted) {
      return
    }
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt))
    await runStep(() =>
      raceWithStartupRestoreBudget(
        restoreLocalStructuredSessionTabsOnce(undefined, {
          signal: restoreAbort.signal,
          timeoutMs: remainingMs
        }),
        signal,
        remainingMs,
        () => restoreAbort.abort()
      )
    )
  } catch (error) {
    restoreAbort.abort()
    console.warn('[structured-session-tabs] startup restore failed; live sync will retry', error)
  }
}
