import { describe, expect, it } from 'vitest'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { LogicalClientSuspendedError } from '../../transport/connection/logical-client-suspended-error'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import { MobileWebBundleFetchError } from '../../transport/web-bundle/mobile-web-bundle-fetch-refusal'
import { updateFailureCauseOf } from '../update-recovery/mobile-web-shell-update-failure'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from './mobile-web-shell-session'
import type {
  CachedGeneration,
  MobileWebShellGates,
  MobileWebShellManifestFacts,
  MobileWebShellSession,
  MobileWebShellSessionEvent
} from './mobile-web-shell-session-contract'

const SHOWN = 'a'.repeat(64)
const NEWER = 'b'.repeat(64)
const COMPAT = {
  schemaVersion: 1,
  runtimeProtocolVersion: 1,
  minCompatibleRuntimeProtocolVersion: 1,
  pageVersion: 4
}
const ROUTES = [{ pathname: '/h/[hostId]', grants: [] }]
const GATES: MobileWebShellGates = {
  statusPending: false,
  statusReadable: true,
  reachability: 'connected',
  hostCapabilities: [MOBILE_WEB_BUNDLE_CAPABILITY],
  hostStatus: { protocolVersion: 1, minCompatibleMobileVersion: 0 }
}
const CACHED: CachedGeneration = {
  buildId: SHOWN,
  directory: 'generations/a',
  totalBytes: 10,
  routes: ROUTES,
  compat: COMPAT
}

function manifest(buildId: string, patch: Partial<MobileWebShellManifestFacts> = {}) {
  return { ...COMPAT, buildId, totalBytes: 10, totalAssets: 1, routes: ROUTES, ...patch }
}

function send(session: MobileWebShellSession, event: MobileWebShellSessionEvent) {
  return reduceMobileWebShellSession(session, event)
}

// The real path to a shown cached page: open gates, cache read, open, then the update check it asks for.
function shownPage(): MobileWebShellSession {
  let session = createMobileWebShellSession('/h/desk', false, true)
  session = send(session, { type: 'gates-changed', gates: GATES }).session
  session = send(session, { type: 'cache-read', flow: session.flow, generation: CACHED }).session
  const opened = send(session, {
    type: 'activated',
    flow: session.flow,
    generationDirectory: CACHED.directory,
    sessionId: 'doc-1',
    buildId: SHOWN,
    totalBytes: 10,
    elapsedMs: 0
  })
  expect(opened.session.state.kind).toBe('ready')
  expect(opened.effects.map((effect) => effect.kind)).toContain('read-manifest')
  return opened.session
}

function failed(session: MobileWebShellSession, error: unknown) {
  return send(session, {
    type: 'download-failed',
    flow: session.flow,
    cause: updateFailureCauseOf(error)
  })
}

describe('update failure classifier', () => {
  it('reads a suspended client as no connection', () => {
    expect(updateFailureCauseOf(new LogicalClientSuspendedError()).reason).toBe('no-connection')
    // The page bridge rebuilds errors as plain Errors, so the message alone must still match.
    expect(updateFailureCauseOf(new Error('Client suspended')).reason).toBe('no-connection')
  })

  it('reads the Not connected prefix as no connection (unit input; the manifest read never sets failWhenDisconnected)', () => {
    expect(updateFailureCauseOf(new Error('Not connected: mobileWeb.bundle')).reason).toBe(
      'no-connection'
    )
  })

  it('keeps every earlier category ahead of the connection match', () => {
    const suspended = new LogicalClientSuspendedError()
    expect(updateFailureCauseOf(markRpcDeliveryUnknown(suspended)).reason).toBe('connection-lost')
    expect(updateFailureCauseOf(new LogicalClientCutoverError(suspended)).reason).toBe(
      'connection-lost'
    )
    expect(updateFailureCauseOf(new Error('mobile_web_bundle_unavailable'))).toEqual({
      reason: 'host-refused',
      hostCode: 'mobile_web_bundle_unavailable'
    })
    expect(updateFailureCauseOf(new MobileWebBundleFetchError('asset-short', 'x')).reason).toBe(
      'asset-short'
    )
    expect(updateFailureCauseOf(new RpcIncompatibleReplyError('op', 'm', [])).reason).toBe(
      'reply-unreadable'
    )
  })

  it('leaves unmarked link and unknown errors visible', () => {
    for (const message of [
      'Connection timeout',
      'Connection interrupted',
      'Client closed',
      'relay session closed',
      'boom'
    ]) {
      expect(updateFailureCauseOf(new Error(message)).reason).toBe('unrecognised-error')
    }
    expect(updateFailureCauseOf('not an error').reason).toBe('unrecognised-error')
  })
})

describe('update notice behind a shown page', () => {
  it('shows nothing for a suspended read and a notice for a real failure', () => {
    const page = shownPage()
    expect(failed(page, new LogicalClientSuspendedError()).session.updateNotice).toBeNull()
    expect(failed(page, new Error('boom')).session.updateNotice).toBe('update-failed')
  })

  it('clears the notice and the recorded failures after the host confirms the shown build', () => {
    const noticed = failed(shownPage(), new Error('boom')).session
    const confirmed = send(noticed, {
      type: 'manifest-read',
      flow: noticed.flow,
      manifest: manifest(SHOWN)
    })
    expect(confirmed.session.updateNotice).toBeNull()
    expect(confirmed.effects).toEqual([{ kind: 'forget-update-failures' }])
  })

  it('keeps the notice for a blocked, newer-build or stale reply', () => {
    const noticed = failed(shownPage(), new Error('boom')).session
    const blocked = send(noticed, {
      type: 'manifest-read',
      flow: noticed.flow,
      manifest: manifest(SHOWN, { schemaVersion: 99 })
    })
    expect(blocked.session.updateNotice).toBe('update-failed')
    const newer = send(noticed, {
      type: 'manifest-read',
      flow: noticed.flow,
      manifest: manifest(NEWER)
    })
    expect(newer.session.updateNotice).toBe('update-failed')
    expect(newer.effects.map((effect) => effect.kind)).toEqual(['stage-update'])
    const stale = send(noticed, {
      type: 'manifest-read',
      flow: noticed.flow - 1,
      manifest: manifest(SHOWN)
    })
    expect(stale.session.updateNotice).toBe('update-failed')
  })

  it('keeps the notice across a remount and drops the retired flow’s late success', () => {
    const noticed = failed(shownPage(), new Error('boom')).session
    const remounted = send(noticed, { type: 'remounted', flow: noticed.flow, sessionId: 'doc-2' })
    expect(remounted.session.updateNotice).toBe('update-failed')
    const late = send(remounted.session, {
      type: 'manifest-read',
      flow: noticed.flow,
      manifest: manifest(SHOWN)
    })
    expect(late.session.updateNotice).toBe('update-failed')
  })
})

describe('update notice on the cached fallback', () => {
  // Try again after a page fault asks the host first, so the saved page waits behind the manifest read.
  function fallback(error: unknown) {
    let session = { ...createMobileWebShellSession('/h/desk', false, true), manifestFirst: true }
    session = send(session, { type: 'gates-changed', gates: GATES }).session
    const read = send(session, { type: 'cache-read', flow: session.flow, generation: CACHED })
    expect(read.effects.map((effect) => effect.kind)).toEqual(['read-manifest'])
    return failed(read.session, error).session
  }

  it('opens the saved page without a notice for a suspended read and with one for a real failure', () => {
    const suspended = fallback(new LogicalClientSuspendedError())
    expect(suspended.state).toEqual({ kind: 'activating', source: 'cache' })
    expect(suspended.updateNotice).toBeNull()
    expect(fallback(new Error('boom')).updateNotice).toBe('update-failed')
  })
})
