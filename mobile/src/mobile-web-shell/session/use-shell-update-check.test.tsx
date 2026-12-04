import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { GenerationStore } from '../generations/generation-store'
import type { MobileWebShellRuntime } from './mobile-web-shell-runtime'
import type { MobileWebShellGates } from './mobile-web-shell-session-contract'
import type { ShellEffectContext } from './mobile-web-shell-session-effects'
import {
  useMobileWebShellSession,
  type MobileWebShellSessionView
} from './use-mobile-web-shell-session'
import { useShellBanner, useShellUpdateCheck } from './use-shell-update-check'
import { createShellPageDeadline } from './shell-page-deadline'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios }
}))
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))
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
const UPDATE_BANNER = { message: 'update-failed', tone: 'failure' }
const ROUTE_BANNER = { message: ROUTE_NOTICE, tone: 'notice' }
let renderer: ReactTestRenderer | undefined
let view: MobileWebShellSessionView
let banner: ReturnType<typeof useShellBanner>[0]
let dismissBanner: () => void
// The session and the banner slot, composed as the screen composes them.
function Harness(props: { hostId: string; notice?: string }) {
  view = useMobileWebShellSession({ hostId: props.hostId, routePathname: '/h/desk', runtime })
  ;[banner, dismissBanner] = useShellBanner({
    sessionId: view.state.kind === 'ready' ? view.state.sessionId : null,
    update: view.updateNotice,
    updateMessages: { 'update-failed': 'update-failed' },
    routeNotice: props.notice
  })
  return null
}
const settle = () =>
  act(async () => {
    // Let the store, open and RPC promise chains run through the real effect runner.
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve()
    }
  })
const succeed = (read: Pending | undefined, assets = SHOWN_ASSETS) =>
  read?.resolve({ id: 'r', ok: true, result: manifestReply(assets) })
async function reply(answer: () => void) {
  answer()
  await settle()
}
async function shownPage(notice?: string) {
  act(() => {
    renderer = create(createElement(Harness, { hostId: 'h1', notice }))
  })
  act(() => edges.onGates?.(GATES))
  await settle()
  expect(view.state.kind).toBe('ready')
  expect(reads).toHaveLength(1)
}
async function resumed() {
  act(() => edges.resume?.())
  await settle()
}
const fail = (read: Pending | undefined) => reply(() => read?.reject(new Error('boom')))
const sessionId = () => (view.state.kind === 'ready' ? view.state.sessionId : null)
// The document dies and the reducer remounts it under a new session id.
async function remounted() {
  const before = sessionId()
  act(() => view.reportShellFailure('render-process-gone'))
  await settle()
  expect(sessionId()).not.toBe(before)
}

beforeEach(() => {
  edges.client = client
  reads = []
  minted = 0
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

describe('update notice episode (rendered session hook)', () => {
  it('shows a real failure, keeps a dismissal through a remount, clears on the shown build, and opens a new episode', async () => {
    await shownPage()
    await fail(reads[0])
    const first = view.updateNotice
    expect(first).toMatchObject({ notice: 'update-failed', dismissed: false })
    expect(banner).toEqual(UPDATE_BANNER)
    act(() => dismissBanner())
    expect(view.updateNotice?.dismissed).toBe(true)
    expect(banner).toBeNull()
    await remounted()
    expect(view.updateNotice?.dismissed).toBe(true)
    expect(banner).toBeNull()
    await resumed()
    await reply(() => succeed(reads[1]))
    expect(view.updateNotice).toBeNull()
    await resumed()
    await fail(reads[2])
    const second = view.updateNotice
    expect(second).toMatchObject({ dismissed: false })
    expect(second).not.toBe(first)
    expect(banner).toEqual(UPDATE_BANNER)
    // The first episode's captured callback cannot dismiss the second.
    act(() => first?.dismiss())
    expect(view.updateNotice).toBe(second)
    expect(banner).toEqual(UPDATE_BANNER)
  })

  it('shows nothing for a suspended read', async () => {
    await shownPage()
    await reply(() => reads[0]?.reject(new Error('Client suspended')))
    expect(view.updateNotice).toBeNull()
    expect(banner).toBeNull()
  })

  it('keeps one identity across unrelated steps', async () => {
    await shownPage()
    await fail(reads[0])
    const episode = view.updateNotice
    act(() => view.reportDocumentStarted())
    act(() => view.reportPageReady())
    expect(view.updateNotice).toBe(episode)
  })

  it('resets on a host swap, and the old callback cannot dismiss the new host’s episode', async () => {
    await shownPage()
    await fail(reads[0])
    const old = view.updateNotice
    act(() => renderer?.update(createElement(Harness, { hostId: 'h2' })))
    expect(view.updateNotice).toBeNull()
    act(() => edges.onGates?.(GATES))
    await settle()
    await fail(reads[1])
    const next = view.updateNotice
    act(() => old?.dismiss())
    expect(view.updateNotice).toBe(next)
    expect(next?.dismissed).toBe(false)
  })
})

describe('banner slot (session and slot composed as on the screen)', () => {
  it('keeps the route notice hidden for the document where the update was dismissed, after the update clears', async () => {
    await shownPage(ROUTE_NOTICE)
    await fail(reads[0])
    // An open update episode holds the slot ahead of the route notice.
    expect(banner).toEqual(UPDATE_BANNER)
    act(() => dismissBanner())
    await resumed()
    await reply(() => succeed(reads[1]))
    expect(view.updateNotice).toBeNull()
    expect(banner).toBeNull()
    // A new document shows the route notice again, as a route-only dismissal does.
    await remounted()
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('holds the slot while a dismissed update lasts, then yields to the route notice in a later document', async () => {
    await shownPage(ROUTE_NOTICE)
    await fail(reads[0])
    act(() => dismissBanner())
    await remounted()
    expect(banner).toBeNull()
    await resumed()
    await reply(() => succeed(reads[1]))
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('shows the route notice once an undismissed update clears', async () => {
    await shownPage(ROUTE_NOTICE)
    await fail(reads[0])
    await resumed()
    await reply(() => succeed(reads[1]))
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('keeps a route-only dismissal to its document', async () => {
    await shownPage(ROUTE_NOTICE)
    expect(banner).toEqual(ROUTE_BANNER)
    act(() => dismissBanner())
    expect(banner).toBeNull()
    await remounted()
    expect(banner).toEqual(ROUTE_BANNER)
  })

  it('hides an update that fails after the slot was dismissed in that document, and shows it in the next', async () => {
    await shownPage(ROUTE_NOTICE)
    act(() => dismissBanner())
    await fail(reads[0])
    expect(view.updateNotice?.dismissed).toBe(false)
    expect(banner).toBeNull()
    await remounted()
    expect(banner).toEqual(UPDATE_BANNER)
  })
})

describe('overlapping manifest reads', () => {
  it('drops an older success that lands after a newer failure', async () => {
    await shownPage()
    await resumed()
    expect(reads).toHaveLength(2)
    await fail(reads[1])
    await reply(() => succeed(reads[0]))
    expect(view.updateNotice?.notice).toBe('update-failed')
  })

  it('drops an older failure that lands after a newer success', async () => {
    await shownPage()
    await fail(reads[0])
    await resumed()
    await resumed()
    await reply(() => succeed(reads[2]))
    expect(view.updateNotice).toBeNull()
    await fail(reads[1])
    expect(view.updateNotice).toBeNull()
  })

  it('drops a reply that crosses a remount (flow guard, kept from base)', async () => {
    await shownPage()
    await fail(reads[0])
    await resumed()
    await remounted()
    await reply(() => succeed(reads[1]))
    expect(view.updateNotice?.notice).toBe('update-failed')
  })
})

describe('read freshness in the runner', () => {
  it('lets only the newest read keep its reply or report', async () => {
    let check: ReturnType<typeof useShellUpdateCheck>[1] | undefined
    function Probe() {
      check = useShellUpdateCheck()[1]
      return null
    }
    act(() => {
      renderer = create(createElement(Probe))
    })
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
    const older = check?.run({ kind: 'read-manifest' }, context)
    const newer = check?.run({ kind: 'read-manifest' }, context)
    succeed(reads[1], [asset('b')])
    await newer
    const kept = manifest.current
    expect(kept?.opened.manifest.buildId).toBe(computeMobileWebBundleId([asset('b')]))
    succeed(reads[0])
    await older
    expect(manifest.current).toBe(kept)
    expect(sent).toHaveLength(1)
  })
})
