import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_WEB_BUNDLE_MANIFEST_METHOD } from '../../../../src/shared/mobile-web-bundle/bundle-rpc-contract'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { createFakeGenerationFileSystem } from '../generations/generation-file-system-fake'
import { createGenerationStore, type GenerationStore } from '../generations/generation-store'
import { deriveHostCacheKey } from '../generations/host-cache-key'
import type { MobileWebShellRuntime } from './mobile-web-shell-runtime'
import type { MobileWebShellGates } from './mobile-web-shell-session-contract'
import type { ShellEffectContext } from './mobile-web-shell-session-effects'
import {
  clearHostBundleRefresh,
  isHostBundleRefreshPending,
  requestHostBundleRefresh
} from '../update-recovery/host-bundle-refresh'
import {
  useMobileWebShellSession,
  type MobileWebShellSessionView
} from './use-mobile-web-shell-session'
import { useShellBanner, useShellUpdateCheck, type ShellNoticeSlot } from './use-shell-update-check'
import { createShellPageDeadline } from './shell-page-deadline'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios }
}))
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))
vi.mock('expo-crypto', async () => {
  const { sha256: hash } = await import('@noble/hashes/sha2.js')
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digest: async (_algorithm: string, data: Uint8Array) => hash(data).buffer
  }
})
// Only the edges are faked: the host link, the gates feed, app resume and the generation store.
type Edges = {
  client: RpcClient | null
  onGates: ((gates: unknown) => void) | null
  resume: (() => void) | null
}
const edges: Edges = vi.hoisted(() => ({ client: null, onGates: null, resume: null }))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: edges.client, clientId: 'client', state: 'connected' })
}))
vi.mock('../../components/host-connection/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => ({
    statusPending: false,
    statusReadable: true,
    hostCapabilities: [],
    hostProtocolWindow: null
  })
}))
vi.mock('../host-gates/use-mobile-web-shell-gates', () => ({
  useMobileWebShellGates: (args: { onGates: (gates: unknown) => void }) => {
    edges.onGates = args.onGates
    return null
  }
}))
vi.mock('./use-resume-swap-consent', () => ({
  useResumeSwapConsent: (_hold: unknown, _hostId: string, onReturn: () => void) => {
    edges.resume = onReturn
    return () => {}
  }
}))
vi.mock('./app-resume-rounds', () => ({ askPagesAgain: () => 0, latestAppResumeRound: () => 0 }))
vi.mock('../diagnostics/shell-lifecycle-line-recorder', () => ({
  recordShellLifecycleLine: () => {}
}))

const asset = (seed: string) => ({
  path: 'index.html',
  sha256: seed.repeat(64),
  byteLength: 1,
  contentType: 'text/html'
})
const SHOWN_ASSETS = [asset('a')]
const SHOWN = computeMobileWebBundleId(SHOWN_ASSETS)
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
const manifestReply = (assets = SHOWN_ASSETS) => ({
  manifest: {
    ...COMPAT,
    buildId: computeMobileWebBundleId(assets),
    entrypoint: 'index.html',
    totalBytes: 1,
    assets,
    routes: ROUTES
  },
  chunkBytes: 1024
})

type Pending = { resolve: (response: RpcResponse) => void; reject: (error: unknown) => void }
let reads: Pending[] = []
const client: RpcClient = {
  sendRequest: () =>
    new Promise<RpcResponse>((resolve, reject) => {
      reads.push({ resolve, reject })
    }),
  subscribe: () => () => {},
  updateTerminalSubscriptionViewport: () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}
const unused = (): never => {
  throw new Error('not used by the update check')
}
const store: GenerationStore = {
  readActiveGeneration: async () => ({
    buildId: SHOWN,
    directory: 'generations/a',
    manifest: manifestReply().manifest
  }),
  openReusableAssets: unused,
  stageGeneration: unused,
  commitGeneration: unused,
  activateStaged: unused,
  isDeferredForReaders: () => false,
  deferCommit: unused,
  holdGeneration: () => ({ release: () => {}, answer: () => {}, withdraw: () => {} }),
  claimUpdate: unused,
  abortStagedGeneration: unused,
  deleteHostCache: async () => {},
  recordUpdateFailure: async () => {},
  readUpdateFailures: async () => [],
  forgetHostUpdateFailures: async () => {}
}
let minted = 0
const runtime: MobileWebShellRuntime = {
  createStore: () => store,
  mintSessionId: () => `doc-${(minted += 1)}`,
  claimSpareSessionId: async () => null,
  now: () => 0,
  setForegroundTimer: () => () => {}
}

const ROUTE_NOTICE = 'route notice'
const MESSAGES = { 'update-failed': 'update-failed' }
const UPDATE_BANNER = { message: 'update-failed', tone: 'failure' }
const ROUTE_BANNER = { message: ROUTE_NOTICE, tone: 'notice' }
type Banner = ReturnType<typeof useShellBanner>[0]
let renderer: ReactTestRenderer | undefined
let view: MobileWebShellSessionView
let banner: Banner
let dismissBanner: () => void
// Every committed and uncommitted render, so a test can read what a render showed before its effects ran.
let renders: { hostId: string; slot: ShellNoticeSlot | null; banner: Banner }[] = []
// The session and the banner slot, composed as the screen composes them.
function Harness(props: { hostId: string; notice?: string }) {
  view = useMobileWebShellSession({ hostId: props.hostId, routePathname: '/h/desk', runtime })
  ;[banner, dismissBanner] = useShellBanner(view.noticeSlot, MESSAGES, props.notice)
  renders.push({ hostId: props.hostId, slot: view.noticeSlot, banner })
  return null
}
const mount = (element: ReactElement) =>
  act(() => {
    if (renderer) {
      renderer.update(element)
    } else {
      renderer = create(element)
    }
  })
const shown = (hostId: string, notice?: string) => mount(createElement(Harness, { hostId, notice }))
// Run the real effect chains for some promise turns, stopping early once the observation holds.
async function run(turns: number, observed: () => boolean = () => false): Promise<void> {
  if (turns > 0 && !observed()) {
    await act(async () => {
      await Promise.resolve()
    })
    await run(turns - 1, observed)
  }
}
// For a reply the shell must ignore there is nothing to observe, so let its promise chain run out.
const flush = () => run(20)
async function until(observed: () => boolean) {
  await run(50, observed)
  expect(observed()).toBe(true)
}
const update = () => view.noticeSlot?.update ?? null
const noticed = () => update() !== null
const cleared = () => view.noticeSlot !== null && update() === null
const sessionId = () => view.noticeSlot?.sessionId ?? null
async function ready(asked: number) {
  act(() => edges.onGates?.(GATES))
  await until(() => view.noticeSlot !== null && reads.length === asked)
}
async function shownPage(notice?: string) {
  shown('h1', notice)
  await ready(1)
}
async function resumed() {
  const asked = reads.length
  act(() => edges.resume?.())
  await until(() => reads.length === asked + 1)
}
const succeed = (read: Pending | undefined, assets = SHOWN_ASSETS) =>
  read?.resolve({ id: 'r', ok: true, result: manifestReply(assets) })
const fail = (read: Pending | undefined, message = 'boom') => read?.reject(new Error(message))
async function failed(read: Pending | undefined) {
  fail(read)
  await until(noticed)
}
async function recovered() {
  await resumed()
  succeed(reads.at(-1))
  await until(cleared)
}
// The document dies and the reducer remounts it under a new session id.
async function remounted() {
  const before = sessionId()
  act(() => view.reportShellFailure('render-process-gone'))
  await until(() => sessionId() !== null && sessionId() !== before)
}

beforeEach(() => {
  edges.client = client
  reads = []
  renders = []
  minted = 0
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  clearHostBundleRefresh('h1')
})

describe('update notice episode (rendered session hook)', () => {
  it('shows a real failure, keeps a dismissal through a remount, clears on the shown build, and shows a new failure', async () => {
    await shownPage()
    await failed(reads[0])
    const first = update()
    expect(first).toMatchObject({ notice: 'update-failed', dismissed: false })
    expect(banner).toEqual(UPDATE_BANNER)
    act(() => dismissBanner())
    expect(update()?.dismissed).toBe(true)
    expect(banner).toBeNull()
    await remounted()
    expect(update()?.dismissed).toBe(true)
    expect(banner).toBeNull()
    await recovered()
    // A new failure in the document where the last one was dismissed is a new episode, and shows.
    await resumed()
    await failed(reads.at(-1))
    const second = update()
    expect(second).not.toBe(first)
    expect(banner).toEqual(UPDATE_BANNER)
    // The first episode's own callback cannot dismiss the second.
    act(() => first?.dismiss())
    expect(update()).toBe(second)
    expect(banner).toEqual(UPDATE_BANNER)
  })

  it('shows a new failure in the same document after the last one was dismissed and recovered', async () => {
    await shownPage()
    const document = sessionId()
    await failed(reads[0])
    act(() => dismissBanner())
    await recovered()
    await resumed()
    await failed(reads.at(-1))
    expect(sessionId()).toBe(document)
    expect(banner).toEqual(UPDATE_BANNER)
  })

  it.each(['Client suspended', 'Not connected: mobileWeb.bundle'])(
    'shows nothing for a read refused with "%s"',
    async (message) => {
      await shownPage()
      fail(reads[0], message)
      await flush()
      expect(update()).toBeNull()
      expect(banner).toBeNull()
    }
  )

  it('keeps an open notice and its identity through unrelated steps and a read the link refused', async () => {
    await shownPage()
    await failed(reads[0])
    const episode = update()
    act(() => view.reportDocumentStarted())
    act(() => view.reportPageReady())
    expect(update()).toBe(episode)
    await resumed()
    fail(reads[1], 'Client suspended')
    await flush()
    expect(update()).toBe(episode)
    expect(banner).toEqual(UPDATE_BANNER)
  })

  it('masks the old host’s document and episode before the passive reset, and ignores its callbacks', async () => {
    await shownPage()
    await failed(reads[0])
    const oldEpisode = update()
    const oldDismiss = dismissBanner
    renders = []
    shown('h2')
    // The first render under the new host runs before the reset effect; it must already show nothing.
    expect(renders.length).toBeGreaterThan(0)
    expect(renders.every((render) => render.slot === null && render.banner === null)).toBe(true)
    await ready(2)
    await failed(reads[1])
    const next = update()
    act(() => oldDismiss())
    act(() => oldEpisode?.dismiss())
    expect(update()).toBe(next)
    expect(banner).toEqual(UPDATE_BANNER)
  })
})

describe('banner slot (session and slot composed as on the screen)', () => {
  it('keeps a route-only dismissal to its document, and still shows an update that fails after it', async () => {
    await shownPage(ROUTE_NOTICE)
    expect(banner).toEqual(ROUTE_BANNER)
    act(() => dismissBanner())
    expect(banner).toBeNull()
    await failed(reads[0])
    expect(banner).toEqual(UPDATE_BANNER)
    await recovered()
    expect(banner).toBeNull()
    await remounted()
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('keeps the route notice pending at an update dismissal hidden through remount and recovery, and shows a different one', async () => {
    await shownPage(ROUTE_NOTICE)
    await failed(reads[0])
    // An open update episode holds the slot ahead of the route notice, even once dismissed.
    expect(banner).toEqual(UPDATE_BANNER)
    act(() => dismissBanner())
    await remounted()
    expect(banner).toBeNull()
    await recovered()
    expect(banner).toBeNull()
    shown('h1', 'another notice')
    expect(banner).toEqual({ message: 'another notice', tone: 'notice' })
  })

  it('holds back a route notice that arrives under a dismissed update, then shows it on recovery in the same document', async () => {
    await shownPage()
    const document = sessionId()
    await failed(reads[0])
    act(() => dismissBanner())
    shown('h1', ROUTE_NOTICE)
    expect(banner).toBeNull()
    await recovered()
    expect(sessionId()).toBe(document)
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('shows the route notice once an undismissed update clears', async () => {
    await shownPage(ROUTE_NOTICE)
    await failed(reads[0])
    await recovered()
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('ignores a callback captured for an episode that cleared, when a later one shows in the same document', async () => {
    await shownPage(ROUTE_NOTICE)
    await failed(reads[0])
    const stale = dismissBanner
    await recovered()
    await resumed()
    await failed(reads.at(-1))
    act(() => stale())
    expect(update()?.dismissed).toBe(false)
    expect(banner).toEqual(UPDATE_BANNER)
    // It remembered no route notice either.
    await recovered()
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('ignores an old document’s callback after the next document’s route notice was dismissed', async () => {
    await shownPage(ROUTE_NOTICE)
    const stale = dismissBanner
    await remounted()
    expect(banner).toEqual(ROUTE_BANNER)
    act(() => dismissBanner())
    expect(banner).toBeNull()
    act(() => stale())
    expect(banner).toBeNull()
  })

  it('keeps the new host’s remembered route notice when the old host’s callback runs after it', async () => {
    await shownPage(ROUTE_NOTICE)
    await failed(reads[0])
    const stale = dismissBanner
    shown('h2', ROUTE_NOTICE)
    await ready(2)
    await failed(reads[1])
    act(() => dismissBanner())
    act(() => stale())
    await recovered()
    expect(banner).toBeNull()
  })

  it('remembers the dismissed pending route notice per host and input, generation and text', () => {
    let slotBanner: Banner = null
    let dismissSlot = (): void => {}
    function Slot(props: { slot: ShellNoticeSlot }) {
      ;[slotBanner, dismissSlot] = useShellBanner(props.slot, MESSAGES, ROUTE_NOTICE)
      return null
    }
    const page = { scope: 'h1', sessionId: 'doc-1', generation: 'generations/a', update: null }
    const show = (slot: ShellNoticeSlot) => mount(createElement(Slot, { slot }))
    show({ ...page, update: { notice: 'update-failed', dismissed: false, dismiss: () => {} } })
    expect(slotBanner).toEqual(UPDATE_BANNER)
    act(() => dismissSlot())
    show({ ...page, sessionId: 'doc-2' })
    expect(slotBanner).toBeNull()
    show({ ...page, sessionId: 'doc-2', generation: 'generations/b' })
    expect(slotBanner).toEqual(ROUTE_BANNER)
    show({ ...page, sessionId: 'doc-2', scope: 'h2' })
    expect(slotBanner).toEqual(ROUTE_BANNER)
  })
})

describe('overlapping manifest reads', () => {
  it('drops an older success that lands after a newer failure', async () => {
    await shownPage()
    await resumed()
    await failed(reads[1])
    succeed(reads[0])
    await flush()
    expect(update()?.notice).toBe('update-failed')
  })

  it('drops an older failure that lands after a newer success', async () => {
    await shownPage()
    await failed(reads[0])
    await resumed()
    await resumed()
    succeed(reads[2])
    await until(cleared)
    fail(reads[1])
    await flush()
    expect(update()).toBeNull()
  })

  it('drops a reply that crosses a remount (flow guard, kept from base)', async () => {
    await shownPage()
    await failed(reads[0])
    await resumed()
    await remounted()
    succeed(reads[1])
    await flush()
    expect(update()?.notice).toBe('update-failed')
  })
})

describe('read freshness in the runner', () => {
  // The runner alone, with a context whose kept reply and reports the test can read.
  function runner() {
    let check: ReturnType<typeof useShellUpdateCheck>[1] | undefined
    function Probe() {
      check = useShellUpdateCheck('h1', { kind: 'checking' })[1]
      return null
    }
    mount(createElement(Probe))
    const sent: unknown[] = []
    const manifest: ShellEffectContext['manifest'] = { current: null }
    const context: ShellEffectContext = {
      store,
      client,
      hostId: 'h1',
      hostKey: 'h1',
      runtime,
      flow: 1,
      startedAt: 0,
      downloads: new Set(),
      deadline: createShellPageDeadline(runtime.setForegroundTimer),
      manifest,
      send: (event) => sent.push(event)
    }
    return { read: () => check?.run({ kind: 'read-manifest' }, context), manifest, sent }
  }

  it('lets only the newest read keep its reply or report', async () => {
    const { read, manifest, sent } = runner()
    const older = read()
    const newer = read()
    succeed(reads[1], [asset('b')])
    await newer
    const kept = manifest.current
    expect(kept?.opened.manifest.buildId).toBe(computeMobileWebBundleId([asset('b')]))
    succeed(reads[0])
    await older
    expect(manifest.current).toBe(kept)
    expect(sent).toHaveLength(1)
  })

  it('leaves a pending Reconnect refresh to the newest read, which consumes it even for an unchanged reply', async () => {
    const { read, manifest, sent } = runner()
    requestHostBundleRefresh('h1')
    const older = read()
    const newer = read()
    succeed(reads[0])
    await older
    expect(isHostBundleRefreshPending('h1')).toBe(true)
    expect(manifest.current).toBeNull()
    expect(sent).toHaveLength(0)
    succeed(reads[1])
    await newer
    expect(isHostBundleRefreshPending('h1')).toBe(false)
    expect(sent).toHaveLength(1)
    // The same manifest again still consumes a new request; a failed read leaves one pending.
    requestHostBundleRefresh('h1')
    const same = read()
    succeed(reads[2])
    await same
    expect(isHostBundleRefreshPending('h1')).toBe(false)
    requestHostBundleRefresh('h1')
    const refused = read()
    fail(reads[3])
    await refused
    expect(isHostBundleRefreshPending('h1')).toBe(true)
  })

  it('commits a foreground download without self-blocking and defers safely when another page holds the active build', async () => {
    const body = new TextEncoder().encode('<html>new</html>')
    const bodyHash = bytesToHex(sha256(body))
    const newAsset = {
      path: 'index.html',
      sha256: bodyHash,
      byteLength: body.byteLength,
      contentType: 'text/html'
    }
    const baseReply = manifestReply([newAsset])
    const reply = { ...baseReply, manifest: { ...baseReply.manifest, totalBytes: body.byteLength } }
    const fs = createFakeGenerationFileSystem()
    const realStore = createGenerationStore({ fileSystem: fs })
    const hostKey = deriveHostCacheKey('h1')
    const liveClient: RpcClient = {
      ...client,
      sendRequest: async (method) => {
        if (method === MOBILE_WEB_BUNDLE_MANIFEST_METHOD) {
          return { id: 'm', ok: true, result: reply }
        }
        return {
          id: 'c',
          ok: true,
          result: {
            buildId: reply.manifest.buildId,
            path: newAsset.path,
            offset: 0,
            assetByteLength: body.byteLength,
            sha256: bodyHash,
            eof: true,
            dataBase64: Buffer.from(body).toString('base64')
          }
        }
      }
    }
    edges.client = liveClient
    const realRuntime: MobileWebShellRuntime = {
      ...runtime,
      createStore: () => realStore
    }

    // 1. Fresh foreground download (no other reader): activating(download) must not hold itself out of committing.
    let sessionView: MobileWebShellSessionView | undefined
    function Probe() {
      sessionView = useMobileWebShellSession({
        hostId: 'h1',
        routePathname: '/h/h1',
        runtime: realRuntime
      })
      return null
    }
    mount(createElement(Probe))
    act(() => {
      edges.onGates?.(GATES)
    })
    await run(20, () => sessionView?.state.kind === 'ready')
    expect(sessionView?.state.kind).toBe('ready')
    if (sessionView?.state.kind === 'ready') {
      expect(sessionView.state.buildId).toBe(reply.manifest.buildId)
    }
    act(() => {
      renderer?.unmount()
      renderer = undefined
    })

    // 2. Stale-cache upgrade while another mounted page holds the old build: defers cleanly and preserves the old build on disk.
    const oldBody = new TextEncoder().encode('<html>old</html>')
    const oldAsset = {
      path: 'index.html',
      sha256: bytesToHex(sha256(oldBody)),
      byteLength: oldBody.byteLength,
      contentType: 'text/html'
    }
    const oldManifest = { ...manifestReply([oldAsset]).manifest, totalBytes: oldBody.byteLength }
    await fs.delete(`${fs.rootUri}/${hostKey}`)
    const oldManifestUri = `${fs.rootUri}/${hostKey}/generations/${oldManifest.buildId}/manifest.json`
    await fs.writeText(oldManifestUri, JSON.stringify(oldManifest))
    const otherHold = realStore.holdGeneration(hostKey, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })

    mount(createElement(Probe))
    act(() => {
      edges.onGates?.(GATES)
    })
    await run(20, () => sessionView?.state.kind === 'ready')
    expect(sessionView?.state.kind).toBe('ready')
    act(() => {
      sessionView?.reportRouteUnsupported()
    })
    await run(25, () => sessionView?.state.kind === 'wall')
    expect(sessionView?.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'bundle-swap-deferred' }
    })
    expect(await fs.fileExists(oldManifestUri)).toBe(true)
    otherHold.release()
    act(() => {
      renderer?.unmount()
      renderer = undefined
    })

    // 3. Stale-cache upgrade when no other web-shell screen holds the host's build: releases own hold, downloads, commits, and reaches ready on the new build.
    await fs.delete(`${fs.rootUri}/${hostKey}`)
    await fs.writeText(oldManifestUri, JSON.stringify(oldManifest))
    mount(createElement(Probe))
    act(() => {
      edges.onGates?.(GATES)
    })
    await run(20, () => sessionView?.state.kind === 'ready')
    expect(sessionView?.state.kind).toBe('ready')
    if (sessionView?.state.kind === 'ready') {
      expect(sessionView.state.buildId).toBe(oldManifest.buildId)
    }
    act(() => {
      sessionView?.reportRouteUnsupported()
    })
    await run(
      30,
      () =>
        sessionView?.state.kind === 'ready' && sessionView.state.buildId === reply.manifest.buildId
    )
    expect(sessionView?.state.kind).toBe('ready')
    if (sessionView?.state.kind === 'ready') {
      expect(sessionView.state.buildId).toBe(reply.manifest.buildId)
    }
  })
})
