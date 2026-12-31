import { createListenerSet } from '#shared/collections/listener-set'
import { isTailscaleEndpoint } from '#shared/remote-runtime/remote-runtime-tailscale-hint'
import { pairedPeerFingerprint } from '../transport/encryption/paired-peer-fingerprint'

const savedModes = ['ask', 'off', 'on', 'paused', 'pending', 'forgetting'] as const
type Mode = (typeof savedModes)[number]
type Action = 'resume' | 'status' | 'login' | 'stop' | 'forget'
type Status = 'off' | 'connecting' | 'connected' | 'disconnecting' | 'login' | 'approval' | 'error'
type Snapshot = {
  mode: Mode | 'unavailable'
  state: Status
  ip?: string
  busy?: boolean
  failedAction?: 'stop' | 'forget'
}
type NativeTailscale = {
  mode(): Mode
  setMode(mode: Mode): void
  update(action: Action): Promise<string>
  route(endpoint: string): string
  systemRoutes?(): string[]
  setSystemRoutes?(peers: string[]): Promise<void>
}

const changes = createListenerSet()
export const subscribeTailscale = changes.subscribe
let native: NativeTailscale | null = null
let snapshot: Snapshot = { mode: 'off', state: 'off' }
let timer: ReturnType<typeof setTimeout> | undefined
let revision = 0
let foreground = false
let fastPollUntil = 0
let systemRoutes: ReadonlySet<string> | null = new Set()
let routeWrite: Promise<void> = Promise.resolve()

export const readTailscale = (): Snapshot => snapshot
export const hasTailscale = (): boolean => native !== null
export const canChooseSystemRoutes = (): boolean =>
  !!native?.systemRoutes && !!native.setSystemRoutes
export const readSystemRoutes = () => systemRoutes

function loadSystemRoutes(): ReadonlySet<string> | null {
  try {
    const peers = native?.systemRoutes ? native.systemRoutes() : []
    // A truncated fingerprint would silently switch its computer to the embedded node.
    return peers.every((peer) => /^[A-Za-z0-9_-]{43}$/.test(peer)) ? new Set(peers) : null
  } catch {
    // An unreadable selection must not silently move a computer to another network.
    return null
  }
}

export function retrySystemRoutes(): void {
  if (systemRoutes === null) {
    systemRoutes = loadSystemRoutes()
    if (systemRoutes) {
      changes.notify()
    }
  }
}

function loadSettings(): Snapshot {
  try {
    const mode = native ? native.mode() : 'off'
    if (savedModes.includes(mode)) {
      systemRoutes = loadSystemRoutes()
      return { mode, state: mode === 'on' || mode === 'pending' ? 'connecting' : 'off' }
    }
  } catch {
    // An unreadable mode is not permission to dial over the system network.
  }
  systemRoutes = null
  return { mode: 'unavailable', state: 'error' }
}

// Only index.js loads Expo. The transport is also imported by Node and desktop.
export function provideTailscale(module: NativeTailscale | null): void {
  native = module
  snapshot = loadSettings()
}

export function setSystemRoute(peer: string, enabled: boolean): Promise<void> {
  return writeSystemRoutes((next) => {
    if (enabled) {
      next.add(peer)
    } else {
      next.delete(peer)
    }
  })
}

export function resetUnreadableRoutes(): Promise<void> {
  return writeSystemRoutes(null)
}

function writeSystemRoutes(change: ((next: Set<string>) => void) | null): Promise<void> {
  const module = native
  const save = async () => {
    if (module !== native || !module?.setSystemRoutes) {
      throw new Error('Tailscale unavailable')
    }
    if (change && !systemRoutes) {
      throw new Error('Tailscale network choices unavailable')
    }
    const next = change ? new Set(systemRoutes) : new Set<string>()
    change?.(next)
    await module.setSystemRoutes([...next])
    if (module === native) {
      systemRoutes = next
      changes.notify()
    }
  }
  routeWrite = routeWrite.then(save, save)
  return routeWrite
}

export class TailscaleRouteError extends Error {}

function directRoute(peer: string | undefined) {
  if (snapshot.mode === 'unavailable') {
    return 'unavailable'
  }
  if (snapshot.mode !== 'on' || (peer && systemRoutes?.has(peer))) {
    return 'system'
  }
  return systemRoutes ? 'embedded' : 'unavailable'
}

export function watchDirectRoute(endpoint: string, publicKeyB64: string, onChange: () => void) {
  if (!native || !isTailscaleEndpoint(endpoint)) {
    return
  }
  const peer = pairedPeerFingerprint(publicKeyB64)
  const route = directRoute(peer)
  return subscribeTailscale(() => {
    if (route !== directRoute(peer)) {
      onChange()
    }
  })
}

export function directRouteFor(endpoint: string, publicKeyB64?: string) {
  if (!native || !isTailscaleEndpoint(endpoint)) {
    return 'system'
  }
  const peer = publicKeyB64 && systemRoutes?.size ? pairedPeerFingerprint(publicKeyB64) : undefined
  return directRoute(peer)
}

export function directSocketUrl(endpoint: string, publicKeyB64?: string): string {
  const choice = directRouteFor(endpoint, publicKeyB64)
  if (!native || choice === 'system') {
    return endpoint
  }
  if (choice === 'unavailable') {
    throw new TailscaleRouteError('Tailscale network choices unavailable')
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

function setSnapshot(next: Snapshot): void {
  snapshot = next
  changes.notify()
}

function publish(next: Snapshot & { mode: Mode }): void {
  if (next.mode !== snapshot.mode) {
    native?.setMode(next.mode)
  }
  setSnapshot(next)
}

export function skipTailscaleSetup(): void {
  if (snapshot.mode === 'ask') {
    try {
      publish({ mode: 'off', state: 'off' })
    } catch {
      setSnapshot({ mode: 'off', state: 'off' })
    }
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

function publishStatus(mode: 'on' | 'pending', state: Status, ip?: string): void {
  const current = revision
  const nextMode = state === 'connected' ? 'on' : mode
  if (
    snapshot.busy ||
    snapshot.mode !== nextMode ||
    snapshot.state !== state ||
    snapshot.ip !== ip
  ) {
    publish({ mode: nextMode, state, ip, failedAction: snapshot.failedAction })
  }
  if (foreground && current === revision) {
    let delay = 30_000
    if (state === 'connecting' || state === 'approval' || state === 'login') {
      delay = Date.now() < fastPollUntil ? 1500 : 10_000
    }
    timer = setTimeout(() => void refresh('status'), delay)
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

function resumeTailscale(): void {
  if (snapshot.mode === 'unavailable') {
    const next = loadSettings()
    if (next.mode === 'unavailable') {
      return
    }
    setSnapshot(next)
  } else {
    retrySystemRoutes()
  }
  if (snapshot.mode === 'forgetting') {
    void disconnectTailscale(true)
    return
  }
  fastPollUntil = Math.max(fastPollUntil, Date.now() + 15_000)
  void refresh('resume')
}

export function setTailscaleForeground(active: boolean): void {
  foreground = active
  if (active) {
    resumeTailscale()
  } else {
    clearTimeout(timer)
  }
}

export async function connectTailscale(
  openLogin: (url: string) => Promise<unknown>
): Promise<void> {
  if (!native || snapshot.busy || snapshot.mode === 'forgetting') {
    return
  }
  if (snapshot.mode === 'unavailable') {
    resumeTailscale()
    return
  }
  const current = cancelPending()
  // Keep existing system routes until this node has joined for the first time.
  const mode = snapshot.mode === 'on' ? 'on' : 'pending'
  try {
    publish({ mode, state: 'connecting', busy: true })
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
        fastPollUntil = Date.now() + 120_000
        publishStatus(mode, 'login')
        if (!foreground || current !== revision) {
          return
        }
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
      setSnapshot({ mode: snapshot.mode, state: 'error' })
    }
  }
}

export async function disconnectTailscale(forget: boolean): Promise<void> {
  if (snapshot.state === 'disconnecting' || (snapshot.mode === 'forgetting' && !forget)) {
    return
  }
  const current = cancelPending()
  const previous = snapshot
  const mode = forget ? 'forgetting' : 'paused'
  const action = forget ? 'forget' : 'stop'
  try {
    native?.setMode(mode)
    setSnapshot({ mode: forget ? 'forgetting' : previous.mode, state: 'disconnecting', busy: true })
    const { state } = await update(action)
    if (current === revision) {
      fastPollUntil = 0
      if (forget) {
        publish({ mode: state === 'off' ? 'off' : 'forgetting', state })
      } else {
        setSnapshot({ mode: 'paused', state })
      }
    }
  } catch {
    if (current === revision) {
      if (snapshot.mode === 'forgetting') {
        setSnapshot({ mode: 'forgetting', state: 'error' })
      } else {
        setSnapshot({ ...previous, busy: false, failedAction: action })
        void refresh('status')
      }
    }
  }
}
