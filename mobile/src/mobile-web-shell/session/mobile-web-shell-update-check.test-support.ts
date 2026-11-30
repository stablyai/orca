import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import type { DeliveredCommitIncident } from '../generations/generation-store'
import type { MobileWebShellUpdateFailureCause } from '../update-recovery/mobile-web-shell-update-failure'
import type {
  CachedGeneration,
  MobileWebShellGates,
  MobileWebShellManifestFacts,
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellSessionEvent
} from './mobile-web-shell-session-contract'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from './mobile-web-shell-session'

// Seeded, credential-free reducer driving for the update-check regressions.
export const ROUTE = '/h/host-a'
export const BUILD_A = 'a'.repeat(64)
export const BUILD_B = 'b'.repeat(64)
export const BUILD_C = 'c'.repeat(64)

const COMPAT = {
  schemaVersion: 1,
  runtimeProtocolVersion: 10,
  minCompatibleRuntimeProtocolVersion: 0,
  pageVersion: 1
}
const ROUTES = [{ pathname: ROUTE, grants: [] }]

export const OPEN: MobileWebShellGates = {
  statusPending: false,
  statusReadable: true,
  reachability: 'connected',
  hostCapabilities: [MOBILE_WEB_BUNDLE_CAPABILITY],
  hostStatus: { protocolVersion: 10, minCompatibleMobileVersion: 0 }
}
export const OFFLINE: MobileWebShellGates = { ...OPEN, reachability: 'unreachable' }
// A second open identity so a reconnect is a new gates event.
export const OPEN_AGAIN: MobileWebShellGates = { ...OPEN, hostStatus: { protocolVersion: 11 } }

export function cachedGeneration(buildId = BUILD_A): CachedGeneration {
  return {
    buildId,
    directory: `file:///gen/${buildId.slice(0, 4)}`,
    totalBytes: 10,
    routes: ROUTES,
    compat: COMPAT
  }
}

export function manifestFacts(buildId: string, blocked = false): MobileWebShellManifestFacts {
  return {
    ...COMPAT,
    ...(blocked ? { schemaVersion: 99 } : {}),
    buildId,
    totalBytes: 10,
    totalAssets: 1,
    routes: ROUTES
  }
}

export const TRANSPORT: MobileWebShellUpdateFailureCause = { reason: 'not-sent', hostCode: null }
export const LOST: MobileWebShellUpdateFailureCause = { reason: 'connection-lost', hostCode: null }
export const BUNDLE: MobileWebShellUpdateFailureCause = {
  reason: 'asset-checksum-mismatch',
  hostCode: null
}
export const SAVE_FAILED: MobileWebShellUpdateFailureCause = {
  reason: 'cache-write-failed',
  hostCode: null
}

export type Driver = {
  session: MobileWebShellSession
  readonly effects: MobileWebShellSessionEffect[]
  send(event: MobileWebShellSessionEvent): MobileWebShellSessionEffect[]
  reads(): number
  checkId(): number
}

export function drive(session = createMobileWebShellSession(ROUTE)): Driver {
  const effects: MobileWebShellSessionEffect[] = []
  const driver: Driver = {
    session,
    effects,
    send(event) {
      const stepped = reduceMobileWebShellSession(driver.session, event)
      driver.session = stepped.session
      effects.push(...stepped.effects)
      return [...stepped.effects]
    },
    reads: () => effects.filter((effect) => effect.kind === 'read-manifest').length,
    checkId: () => {
      const check = driver.session.updateCheck
      if (check === null) {
        throw new Error('no check in flight')
      }
      return check.id
    }
  }
  return driver
}

// Open cache under open gates: the activation's first verdict issues check 1 behind the ready page.
export function readyWithCheck(
  options: { incident?: DeliveredCommitIncident | null; gates?: MobileWebShellGates } = {}
): Driver {
  const driver = drive()
  const gates = options.gates ?? OPEN
  driver.send({ type: 'gates-changed', gates })
  driver.send({
    type: 'cache-read',
    flow: driver.session.flow,
    generation: cachedGeneration(),
    resolution: 'resolved',
    incident: options.incident ?? null
  })
  activateCache(driver)
  return driver
}

export function activateCache(driver: Driver, buildId = BUILD_A, sessionId = 'page-1'): void {
  driver.send({
    type: 'activated',
    flow: driver.session.flow,
    generationDirectory: cachedGeneration(buildId).directory,
    sessionId,
    buildId,
    totalBytes: 10,
    elapsedMs: 1
  })
}

export function failCheck(driver: Driver, cause: MobileWebShellUpdateFailureCause): void {
  driver.send({ type: 'download-failed', check: driver.checkId(), cause })
}

export function recordsOf(effects: readonly MobileWebShellSessionEffect[]) {
  return effects.flatMap((effect) =>
    effect.kind === 'record-update-failure' ? [effect.failure] : []
  )
}
