import type { AcpLaunchAccount } from '../acp/launch/acp-launch-contract'
import { forgetCursorSessionLogin, noteCursorSessionLogin } from './cursor-session-login'

let spawnHolds = 0
const spawnWaiters: (() => void)[] = []

type SelectionChangedListener = (committed: () => boolean) => void

/** No saved account: cursor-agent keeps whatever login it already holds. */
const NONE = ''

let noted = false
let consumerId: string | null = null
let emails = new Map<string, string | null>()
const listeners = new Set<SelectionChangedListener>()

export type CursorLoginSelection = AcpLaunchAccount & {
  email(key: string): string | null
  onChanged(listener: SelectionChangedListener): () => void
}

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
    releaseCursorLoginAcrossSpawn()
    child.onExit(() => forgetCursorSessionLogin(chat.sessionId))
  },
  email: (key) => emails.get(key) ?? null,
  onChanged: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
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

function releaseSpawnWaiters(): void {
  const pending = spawnWaiters.splice(0)
  for (const resume of pending) {
    resume()
  }
}

/** Later keychain writes wait until the child has started reading this login. */
export function holdCursorLoginAcrossSpawn(): void {
  if (process.platform !== 'darwin' || process.env.VITEST === 'true') {
    return
  }
  spawnHolds += 1
}

export function releaseCursorLoginAcrossSpawn(): void {
  if (spawnHolds === 0) {
    return
  }
  spawnHolds -= 1
  if (spawnHolds === 0) {
    releaseSpawnWaiters()
  }
}

/** Pool writes wait here while a Cursor child is between its last prepare and spawn. */
export function cursorLoginSpawnGate(): Promise<void> {
  if (spawnHolds === 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      spawnHolds = 0
      releaseSpawnWaiters()
    }, 15_000)
    timer.unref()
    spawnWaiters.push(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export function resetCursorLoginSelectionForTests(): void {
  spawnHolds = 0
  releaseSpawnWaiters()
  noted = false
  consumerId = null
  emails = new Map()
  listeners.clear()
}
