import type { AcpLaunchAccount } from '../acp/launch/acp-launch-contract'
import { forgetCursorSessionLogin, noteCursorSessionLogin } from './cursor-session-login'

type SpawnHold = { timer: ReturnType<typeof setTimeout> }

// One hold per chat. A launch that never took one cannot release another chat's hold.
const holds = new Map<string, SpawnHold>()
const spawnWaiters: (() => void)[] = []

type SelectionChangedListener = (committed: () => boolean) => void

/** No saved account: cursor-agent keeps whatever login it already holds. */
const NONE = ''

let noted = false
let consumerId: string | null = null
let emails = new Map<string, string | null>()
const listeners = new Set<SelectionChangedListener>()

function knownId(): string | null {
  return noted ? (consumerId ?? NONE) : null
}

export const CURSOR_LOGIN_SELECTION: CursorLoginSelection = {
  atLaunch: async () => {
    if (process.platform !== 'darwin' || process.env.VITEST === 'true') {
      return ''
    }
    const { ensureCursorConsumerReady } = await import('./cursor-account-pool-host')
    return ensureCursorConsumerReady()
  },
  current: () => knownId(),
  target: () => knownId(),
  launchedId: (_launch, accountKey) => (accountKey ? accountKey : undefined),
  spawned: (child, chat) => {
    noteCursorSessionLogin(chat.sessionId, chat.key ?? null)
    child.onExit(() => forgetCursorSessionLogin(chat.sessionId))
  },
  email: (key) => emails.get(key) ?? null,
  onChanged: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}

export type CursorLoginSelection = AcpLaunchAccount & {
  email(key: string): string | null
  onChanged(listener: SelectionChangedListener): () => void
}

/** `notify` restarts idle Orca-owned cursor-agent processes. The first note can opt out. */
export function noteCursorLoginSelection(
  id: string | null,
  nextEmails: Map<string, string | null>,
  notify: boolean
): void {
  const previous = noted ? consumerId : undefined
  noted = true
  consumerId = id
  emails = nextEmails
  if (!notify || previous === id) {
    return
  }
  const seen = id
  listeners.forEach((listener) => listener(() => consumerId === seen))
}

function wakeSpawnWaiters(): void {
  if (holds.size > 0) {
    return
  }
  const pending = spawnWaiters.splice(0)
  for (const resume of pending) {
    resume()
  }
}

function armSpawnHold(sessionId: string): void {
  if (holds.has(sessionId)) {
    return
  }
  const timer = setTimeout(() => {
    releaseCursorLoginAcrossSpawn(sessionId)
  }, 15_000)
  timer.unref()
  holds.set(sessionId, { timer })
}

/** Later keychain writes wait until this chat's child has started reading its login. */
export function holdCursorLoginAcrossSpawn(sessionId: string): void {
  if (process.platform !== 'darwin' || process.env.VITEST === 'true') {
    return
  }
  armSpawnHold(sessionId)
}

/** Arms a hold under Vitest. Production launches use `holdCursorLoginAcrossSpawn`. */
export function armCursorLoginSpawnHoldForTests(sessionId: string): void {
  armSpawnHold(sessionId)
}

export function releaseCursorLoginAcrossSpawn(sessionId: string): void {
  const hold = holds.get(sessionId)
  if (!hold) {
    return
  }
  holds.delete(sessionId)
  clearTimeout(hold.timer)
  wakeSpawnWaiters()
}

/** Keeps a keychain write off this chat until its child process exists. */
export async function withCursorLoginHeldAcrossSpawn<T>(
  agent: string,
  sessionId: string,
  run: () => Promise<T>
): Promise<T> {
  if (agent === 'cursor') {
    holdCursorLoginAcrossSpawn(sessionId)
  }
  try {
    return await run()
  } finally {
    releaseCursorLoginAcrossSpawn(sessionId)
  }
}

/** Pool writes wait here while any Cursor child is between its last prepare and spawn. */
export async function cursorLoginSpawnGate(): Promise<void> {
  while (holds.size > 0) {
    await new Promise<void>((resolve) => {
      spawnWaiters.push(resolve)
    })
  }
}

export function resetCursorLoginSelectionForTests(): void {
  for (const hold of holds.values()) {
    clearTimeout(hold.timer)
  }
  holds.clear()
  wakeSpawnWaiters()
  noted = false
  consumerId = null
  emails = new Map()
  listeners.clear()
}
