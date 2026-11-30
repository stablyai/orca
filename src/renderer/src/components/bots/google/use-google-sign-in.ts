import { useCallback, useState, useSyncExternalStore } from 'react'
import type {
  GoogleAccountView,
  GoogleSignInAsk,
  GoogleSignInPrompt
} from '../../../../../shared/google/google-connect-types'
import type { GoogleServiceChoice } from '../../../../../shared/google/google-scopes'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotRef } from '@/lib/bot-hosts'
import { cancelGoogleSignIn, connectGoogle, type GoogleSignInWay } from './google-connect-client'

export type GoogleSignInState =
  | { kind: 'idle' }
  /** `prompt` arrives once the host has the Google link, with where it opened; Open again reopens it. */
  | { kind: 'waiting'; prompt: GoogleSignInPrompt | null; way?: GoogleSignInWay }
  | { kind: 'failed'; error: string }

const IDLE: GoogleSignInState = { kind: 'idle' }

type SignInSlot = {
  state: GoogleSignInState
  // Whether the module's running sign-in is this slot's, so cancel never stops another surface's.
  waiting: boolean
  // A cancelled run's rejection is what the person asked for, not a failure to show.
  runs: number
  listeners: Set<() => void>
}

function newSlot(): SignInSlot {
  return { state: IDLE, waiting: false, runs: 0, listeners: new Set() }
}

// A chat card's slot outlives its row, which virtualization remounts on scroll; idle slots are dropped.
const keptSlots = new Map<string, SignInSlot>()
const KEPT_SETTLED_SLOTS = 16

function keptSlot(key: string): SignInSlot {
  let slot = keptSlots.get(key)
  if (!slot) {
    slot = newSlot()
    keptSlots.set(key, slot)
  }
  return slot
}

function nextRun(slot: SignInSlot): number {
  slot.runs += 1
  return slot.runs
}

function showIn(slot: SignInSlot, key: string | undefined, next: GoogleSignInState): void {
  slot.waiting = next.kind === 'waiting'
  slot.state = next
  if (key !== undefined && next.kind === 'idle' && keptSlots.get(key) === slot) {
    keptSlots.delete(key)
  } else if (key !== undefined && next.kind === 'failed') {
    const settled = [...keptSlots].filter(([, other]) => !other.waiting)
    for (const [oldKey] of settled.slice(0, Math.max(0, settled.length - KEPT_SETTLED_SLOTS))) {
      keptSlots.delete(oldKey)
    }
  }
  slot.listeners.forEach((listener) => listener())
}

/** One Connect Google at a time from this surface: its state, and a cancel that stops it on the host
 *  (only while it's waiting) and clears it. */
export function useGoogleSignIn(
  target: RuntimeClientTarget,
  /** The bot it signs in for, so a server's page opens in that bot's workspace. */
  bot?: BotRef,
  /** A card in a chat row: a running sign-in stays shown, and cancellable, when the row remounts. */
  memoryKey?: string
): {
  state: GoogleSignInState
  connect: (
    services: readonly GoogleServiceChoice[],
    account?: string,
    options?: Pick<GoogleSignInAsk, 'currentApp'>
  ) => Promise<GoogleAccountView | null>
  cancel: () => void
} {
  const [ownSlot] = useState(newSlot)
  const slot = memoryKey === undefined ? ownSlot : keptSlot(memoryKey)
  const subscribe = useCallback(
    (listener: () => void) => {
      slot.listeners.add(listener)
      return () => slot.listeners.delete(listener)
    },
    [slot]
  )
  const state = useSyncExternalStore(subscribe, () => slot.state)
  const connect = useCallback(
    async (
      services: readonly GoogleServiceChoice[],
      account?: string,
      options?: Pick<GoogleSignInAsk, 'currentApp'>
    ) => {
      // One run per surface: a second press would orphan the first's Cancel.
      if (slot.waiting) {
        return null
      }
      const run = nextRun(slot)
      const show = (next: GoogleSignInState): void => showIn(slot, memoryKey, next)
      show({ kind: 'waiting', prompt: null })
      try {
        const connected = await connectGoogle(
          target,
          {
            services,
            ...(account ? { account } : {}),
            ...(options?.currentApp ? { currentApp: true } : {}),
            ...(bot ? { bot } : {})
          },
          (prompt, way) => {
            if (slot.runs === run) {
              show({ kind: 'waiting', prompt, way })
            }
          }
        )
        if (slot.runs !== run) {
          // Cancelled meanwhile: what it signed in isn't this surface's to act on.
          return null
        }
        show(IDLE)
        return connected
      } catch (error) {
        if (slot.runs === run) {
          show({ kind: 'failed', error: error instanceof Error ? error.message : String(error) })
        }
        return null
      }
    },
    [target, bot, slot, memoryKey]
  )
  const cancel = useCallback(() => {
    nextRun(slot)
    if (slot.waiting) {
      void cancelGoogleSignIn()
    }
    showIn(slot, memoryKey, IDLE)
  }, [slot, memoryKey])
  return { state, connect, cancel }
}
