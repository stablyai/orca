import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import { MobileWebBundleFetchError } from '../../transport/web-bundle/mobile-web-bundle-fetch-refusal'
import type { MobileWebShellGates } from './mobile-web-shell-session-contract'
import type { MobileWebShellRuntime } from './mobile-web-shell-runtime'
import type { GenerationStore } from '../generations/generation-store'

const runRpcOperation = vi.hoisted(() => vi.fn())
const gatesListener = vi.hoisted((): { current: ((gates: unknown) => void) | null } => ({
  current: null
}))

vi.mock('../../transport/rpc/rpc-operation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../transport/rpc/rpc-operation')>()),
  runRpcOperation
}))
vi.mock('../../transport/web-bundle/mobile-web-bundle-window-reader', () => ({
  mobileWebBundleStreamBytes: () => 10
}))
vi.mock('../generations/generation-store-file-system', () => ({
  generationDirectoryPath: (directory: string) => directory
}))
vi.mock('./mobile-web-shell-runtime', () => ({
  DOCUMENT_LOAD_DEADLINE_MS: 1,
  PAGE_READY_DEADLINE_MS: 1,
  createMobileWebShellRuntime: () => {
    throw new Error('tests pass their own runtime')
  }
}))
vi.mock('../../components/host-connection/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => ({
    statusPending: false,
    statusReadable: true,
    hostCapabilities: [],
    hostProtocolWindow: {}
  })
}))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: {}, state: 'connected' })
}))
vi.mock('../../transport/connection/mobile-page-client-capabilities', () => ({
  notePageVersion: () => {}
}))
vi.mock('../host-gates/use-mobile-web-shell-gates', () => ({
  useMobileWebShellGates: (args: { onGates: (gates: unknown) => void }) => {
    gatesListener.current = args.onGates
    return null
  }
}))
vi.mock('../diagnostics/shell-lifecycle-line-recorder', () => ({
  recordShellLifecycleLine: () => {}
}))
vi.mock('./use-resume-swap-consent', () => ({ useResumeSwapConsent: () => () => {} }))
vi.mock('./app-resume-rounds', () => ({ askPagesAgain: () => 0, latestAppResumeRound: () => 0 }))

const { useMobileWebShellSession } = await import('./use-mobile-web-shell-session')
type View = ReturnType<typeof useMobileWebShellSession>

const ROUTE = '/h/host-a'
const BUILD_A = 'a'.repeat(64)
const OPEN: MobileWebShellGates = {
  statusPending: false,
  statusReadable: true,
  reachability: 'connected',
  hostCapabilities: [MOBILE_WEB_BUNDLE_CAPABILITY],
  hostStatus: { protocolVersion: 10, minCompatibleMobileVersion: 0 }
}
const manifest = {
  schemaVersion: 1,
  buildId: BUILD_A,
  minCompatibleRuntimeProtocolVersion: 0,
  runtimeProtocolVersion: 10,
  pageVersion: 1,
  entrypoint: 'index.html',
  totalBytes: 10,
  assets: [
    { path: 'index.html', sha256: 'c'.repeat(64), byteLength: 10, contentType: 'text/html' }
  ],
  routes: [
    { pathname: ROUTE, grants: [] },
    { pathname: '/h/host-b', grants: [] }
  ]
}

// A seeded, credential-free store and runtime through the hook's existing runtime seam.
function seededRuntime(): MobileWebShellRuntime {
  let minted = 0
  const store = {
    readShellGeneration: async () => ({
      resolution: 'resolved',
      active: { buildId: BUILD_A, directory: 'file:///gen/a', manifest },
      incident: null
    }),
    holdGeneration: () => ({ release: () => {}, answer: () => {}, withdraw: () => {} }),
    recordUpdateFailure: async () => {},
    forgetHostUpdateFailures: async () => {},
    deleteHostCache: async () => {},
    ackCommitIncident: () => {}
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flows under test call only these store methods.
    createStore: () => store as unknown as GenerationStore,
    mintSessionId: () => `page-${++minted}`,
    claimSpareSessionId: async () => null,
    now: () => 0,
    setForegroundTimer: () => () => {}
  }
}

const views: View[] = []
function Probe(props: { hostId: string; runtime: MobileWebShellRuntime }) {
  views.push(
    useMobileWebShellSession({
      hostId: props.hostId,
      routePathname: `/h/${props.hostId}`,
      runtime: props.runtime
    })
  )
  return null
}
const latest = (): View => views[views.length - 1]!

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  views.length = 0
  runRpcOperation.mockReset()
})

async function mountReady(runtime = seededRuntime(), hostId = 'host-a') {
  let replyNext: { resolve: (value: unknown) => void; reject: (error: unknown) => void } | null =
    null
  runRpcOperation.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        replyNext = { resolve, reject }
      })
  )
  await act(async () => {
    renderer = create(createElement(Probe, { hostId, runtime }))
  })
  await act(async () => gatesListener.current?.(OPEN))
  await flush()
  return {
    runtime,
    reply: () => {
      if (replyNext === null) {
        throw new Error('no manifest read in flight')
      }
      return replyNext
    }
  }
}

describe('notice projection and dismissal', () => {
  it('T-F1 / T-F4a: a failed check shows, dismisses, survives a remount, clears, and a new episode shows again', async () => {
    const { reply } = await mountReady()
    expect(latest().state.kind).toBe('ready')
    expect(latest().noticeView.notice).toBeNull()

    await act(async () =>
      reply().reject(new MobileWebBundleFetchError('asset-checksum-mismatch', 'x'))
    )
    await flush()
    const shown = latest().noticeView
    expect(shown.notice).toEqual({ id: 1, dismissed: false })

    await act(async () => latest().dismissNotice(shown.epoch, 1))
    expect(latest().noticeView.notice).toEqual({ id: 1, dismissed: true })

    // The renderer is lost and remounted on the same verified bytes.
    await act(async () => latest().reportShellFailure('render-process-gone'))
    await flush()
    expect(latest().state.kind === 'ready' && latest().state).toMatchObject({ sessionId: 'page-2' })
    expect(latest().noticeView.notice).toEqual({ id: 1, dismissed: true })

    // Retry keeps the episode; its first verdict reads again and the host confirms the shown build.
    const beforeRetry = latest().noticeView.epoch
    await act(async () => latest().retry())
    await flush()
    expect(latest().noticeView.epoch).toBeGreaterThan(beforeRetry)
    await act(async () => reply().resolve({ manifest }))
    await flush()
    expect(latest().noticeView.notice).toBeNull()

    // A later failure is a new episode, shown undismissed.
    await act(async () => latest().retry())
    await flush()
    await act(async () =>
      reply().reject(new MobileWebBundleFetchError('asset-checksum-mismatch', 'x'))
    )
    await flush()
    expect(latest().noticeView.notice).toEqual({ id: 2, dismissed: false })
  })

  it('T-D21c: a tap rendered before a retry is dropped', async () => {
    const { reply } = await mountReady()
    await act(async () =>
      reply().reject(new MobileWebBundleFetchError('asset-checksum-mismatch', 'x'))
    )
    await flush()
    const rendered = latest().noticeView
    await act(async () => latest().retry())
    await flush()
    await act(async () => latest().dismissNotice(rendered.epoch, 1))
    expect(latest().noticeView.notice).toEqual({ id: 1, dismissed: false })
  })

  it('T-D21a / T-F4b: a host change resets the episode, and a stale tap from the old host is dropped', async () => {
    const runtime = seededRuntime()
    const { reply } = await mountReady(runtime)
    await act(async () =>
      reply().reject(new MobileWebBundleFetchError('asset-checksum-mismatch', 'x'))
    )
    await flush()
    const hostA = latest().noticeView
    expect(hostA.notice?.id).toBe(1)
    await act(async () => renderer?.update(createElement(Probe, { hostId: 'host-b', runtime })))
    await act(async () => gatesListener.current?.(OPEN))
    await flush()
    expect(latest().noticeView.notice).toBeNull()
    await act(async () =>
      reply().reject(new MobileWebBundleFetchError('asset-checksum-mismatch', 'x'))
    )
    await flush()
    expect(latest().noticeView.notice).toEqual({ id: 1, dismissed: false })
    await act(async () => latest().dismissNotice(hostA.epoch, 1))
    expect(latest().noticeView.notice).toEqual({ id: 1, dismissed: false })
  })

  it('T-R1 (rendered): a check that was never sent shows nothing', async () => {
    const { reply } = await mountReady()
    const { markRpcNotSent } = await import('../../transport/rpc/rpc-not-sent')
    await act(async () => reply().reject(markRpcNotSent(new Error('Not connected: x'))))
    await flush()
    expect(latest().noticeView.notice).toBeNull()
    expect(latest().state.kind).toBe('ready')
  })
})
