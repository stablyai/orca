import type { AcpLaunchAccount } from '../acp/launch/acp-launch-contract'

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

export function resetCursorLoginSelectionForTests(): void {
  noted = false
  consumerId = null
  emails = new Map()
  listeners.clear()
}
