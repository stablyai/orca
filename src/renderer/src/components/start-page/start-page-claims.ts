const CHANNEL = 'orca-start-pages'
const ANSWER_WAIT_MS = 400

type Message = { wanted?: string; taken?: string; to?: string; from: string }

const self = `${Date.now()}-${Math.random()}`
/** Pages this window has, each with what gives it up again. */
const held = new Map<string, () => void>()
/** Pages asked for and not answered yet, where there are no locks. */
const asking = new Set<string>()
let channel: BroadcastChannel | null = null

// Locks need a secure page, which the web client on a plain HTTP address is not.
const locks = (): LockManager | undefined =>
  typeof navigator === 'undefined' ? undefined : navigator.locks

/** Claims a page for this window; false while another window has it open. */
export function claimStartPage(key: string): Promise<boolean> {
  if (held.has(key)) {
    return Promise.resolve(true)
  }
  const manager = locks()
  return manager ? claimWithLock(manager, key) : claimByAsking(key)
}

/** Claims a page this window made, which no other can have. */
export function ownStartPage(key: string): void {
  if (held.has(key)) {
    return
  }
  const manager = locks()
  if (manager) {
    // Closing before the lock callback runs resolves its lifetime immediately.
    const lifetime = new Promise<void>((release) => held.set(key, release))
    void manager
      .request(`orca:start-page:${key}`, { ifAvailable: true }, (lock) => lock && lifetime)
      .catch(() => {
        if (held.has(key)) {
          openChannel()
        }
      })
  } else {
    openChannel()
    held.set(key, () => {})
  }
}

export function releaseStartPage(key: string): void {
  held.get(key)?.()
  held.delete(key)
}

function claimWithLock(manager: LockManager, key: string): Promise<boolean> {
  return new Promise((resolve) => {
    // The browser gives the lock up with the window, however that ends.
    void manager
      .request(`orca:start-page:${key}`, { ifAvailable: true }, (lock) => {
        resolve(lock !== null)
        return lock && new Promise<void>((release) => held.set(key, release))
      })
      .catch(() => resolve(claimByAsking(key)))
  })
}

function claimByAsking(key: string): Promise<boolean> {
  const others = openChannel()
  if (!others) {
    held.set(key, () => {})
    return Promise.resolve(true)
  }
  asking.add(key)
  return new Promise((resolve) => {
    const settle = (free: boolean): void => {
      clearTimeout(timer)
      others.removeEventListener('message', onAnswer)
      asking.delete(key)
      if (free) {
        held.set(key, () => {})
      }
      resolve(free)
    }
    const onAnswer = ({ data }: MessageEvent<Message>): void => {
      if ((data.to === self && data.taken === key) || (data.wanted === key && data.from < self)) {
        settle(false)
      }
    }
    const timer = setTimeout(() => settle(true), ANSWER_WAIT_MS)
    others.addEventListener('message', onAnswer)
    others.postMessage({ wanted: key, from: self } satisfies Message)
  })
}

function openChannel(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === 'undefined') {
    return channel
  }
  const opened = new BroadcastChannel(CHANNEL)
  opened.addEventListener('message', ({ data }: MessageEvent<Message>) => {
    const { wanted, from } = data
    // Of two windows that ask at once, one has to give way.
    if (wanted !== undefined && (held.has(wanted) || (asking.has(wanted) && self < from))) {
      opened.postMessage({ taken: wanted, to: from, from: self } satisfies Message)
    }
  })
  channel = opened
  return opened
}
