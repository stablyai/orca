import { createListenerSet } from '../../../src/shared/collections/listener-set'
import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'

type Mode = 'ask' | 'off' | 'on' | 'paused' | 'pending'
type Action = 'resume' | 'status' | 'login' | 'stop' | 'forget'
type Status = 'off' | 'connecting' | 'connected' | 'login' | 'approval' | 'error'
type Snapshot = { mode: Mode; state: Status; ip?: string; busy?: boolean }
type NativeTailscale = {
  mode(): Mode
  setMode(mode: Mode): void
  update(action: Action): Promise<string>
  route(endpoint: string): string
}

const changes = createListenerSet()
export const subscribeTailscale = changes.subscribe
let native: NativeTailscale | null = null
let snapshot: Snapshot = { mode: 'off', state: 'off' }
let timer: ReturnType<typeof setTimeout> | undefined
let revision = 0
let foreground = false
let pendingUntil = 0

export const readTailscale = (): Snapshot => snapshot
export const hasTailscale = (): boolean => native !== null

// Only index.js loads Expo. The transport is also imported by Node and desktop.
export function provideTailscale(module: NativeTailscale | null): void {
  native = module
  const mode = native?.mode() ?? 'off'
  snapshot = { mode, state: mode === 'on' || mode === 'pending' ? 'connecting' : 'off' }
}

export class TailscaleRouteError extends Error {}

export function directSocketUrl(endpoint: string): string {
  if (!native || snapshot.mode !== 'on' || !isTailscaleEndpoint(endpoint)) {
    return endpoint
  }
  try {
    const route = native.route(endpoint)
    if (route) {
      return route
    }
  } catch {
    // Native errors can include the one-time route or the original endpoint.
  }
  throw new TailscaleRouteError('Tailscale route unavailable')
}

function publish(next: Snapshot): void {
  if (next.mode !== snapshot.mode) {
    native?.setMode(next.mode)
  }
  snapshot = next
  changes.notify()
}

export function skipTailscaleSetup(): void {
  if (snapshot.mode === 'ask') {
    publish({ mode: 'off', state: 'off' })
  }
}

async function update(action: Action) {
  if (!native) {
    throw new Error('Tailscale unavailable')
  }
  const result: { state: Status; ip?: string; login?: string } = JSON.parse(
    await native.update(action)
  )
  return result
}

function cancelPending(): number {
  clearTimeout(timer)
  return ++revision
}

function publishStatus(mode: Mode, state: Status, ip?: string): void {
  const nextMode = state === 'connected' ? 'on' : mode
  const pending = Date.now() < pendingUntil
  let delay = nextMode === 'on' ? 30_000 : 0
  if (state === 'connecting' || state === 'approval' || (state === 'login' && pending)) {
    delay = pending ? 1500 : 10_000
  }
  if (foreground && delay > 0) {
    timer = setTimeout(() => void refresh('status'), delay)
  }
  if (
    snapshot.busy ||
    snapshot.mode !== nextMode ||
    snapshot.state !== state ||
    snapshot.ip !== ip
  ) {
    publish({ mode: nextMode, state, ip })
  }
}

async function refresh(action: 'resume' | 'status'): Promise<void> {
  const { mode } = snapshot
  if (!foreground || snapshot.busy || (mode !== 'on' && mode !== 'pending')) {
    return
  }
  const current = cancelPending()
  try {
    const { state, ip } = await update(action)
    if (current === revision && foreground) {
      publishStatus(mode, state, ip)
    }
  } catch {
    if (current === revision && foreground) {
      publishStatus(mode, 'error')
    }
  }
}

export function setTailscaleForeground(active: boolean): void {
  foreground = active
  if (active) {
    pendingUntil = Math.max(pendingUntil, Date.now() + 15_000)
    void refresh('resume')
  } else {
    clearTimeout(timer)
  }
}

export async function connectTailscale(
  openLogin: (url: string) => Promise<unknown>
): Promise<void> {
  if (!native || snapshot.busy) {
    return
  }
  const current = cancelPending()
  // Keep existing system routes until this node has joined for the first time.
  const mode = snapshot.mode === 'on' ? 'on' : 'pending'
  publish({ mode, state: 'connecting', busy: true })
  try {
    const deadline = Date.now() + 30_000
    while (current === revision) {
      const { state, ip, login } = await update('login')
      if (current !== revision) {
        return
      }
      if (login) {
        const url = new URL(login)
        if (
          url.protocol !== 'https:' ||
          url.host !== 'login.tailscale.com' ||
          url.username ||
          url.password
        ) {
          throw new Error('Invalid sign-in URL')
        }
        publish({ mode, state: 'login' })
        if (!foreground) {
          return
        }
        pendingUntil = Date.now() + 120_000
        timer = setTimeout(() => void refresh('status'), 1500)
        await openLogin(login)
        void refresh('status')
        return
      }
      if (state !== 'login' && state !== 'connecting') {
        publishStatus(mode, state, ip)
        return
      }
      if (Date.now() >= deadline) {
        throw new Error('Tailscale sign-in timed out')
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  } catch {
    if (current === revision) {
      publish({ mode, state: 'error' })
    }
  }
}

export async function disconnectTailscale(forget: boolean): Promise<void> {
  cancelPending()
  pendingUntil = 0
  publish({ mode: 'paused', state: 'off', busy: true })
  try {
    const { state } = await update(forget ? 'forget' : 'stop')
    publish({ mode: forget && state === 'off' ? 'off' : 'paused', state })
  } catch {
    publish({ mode: 'paused', state: 'error' })
  }
}
