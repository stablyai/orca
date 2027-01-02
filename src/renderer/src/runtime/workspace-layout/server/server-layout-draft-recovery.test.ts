import { afterEach, expect, it, vi } from 'vitest'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import { flushPureClientDesktopOverlays } from './pure-client-overlay-flush'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  LEAF_ID,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  settle,
  WT
} from './testing/server-layout-frames.test-fixture'

const mocks = vi.hoisted(
  (): {
    streams: ReturnType<typeof createFakeLayoutStreams> | null
    owners: Map<string, string>
  } => ({
    streams: null,
    owners: new Map<string, string>()
  })
)
vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))
vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string) =>
    mocks.owners.get(key) ?? null
}))
vi.mock('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async () => {}
}))

const harness = createServerHarness(mocks)
afterEach(() => {
  harness.uninstallAll()
  setPureClientPartitionFrozen(ENV, false)
  vi.unstubAllGlobals()
})

it.each(['refused', 'held', 'offline'] as const)(
  'keeps edits and explicit discards while a paired server is %s',
  async (mode) => {
    const patches: PureClientDesktopOverlayPatch[] = []
    let notify!: (event: { environmentId: string; frozen: boolean }) => void
    const session = {
      onPureClientFrozenChanged: (cb: typeof notify) => {
        notify = cb
      },
      setPureClientFrozen: async () => notify({ environmentId: ENV, frozen: true }),
      savePureClientDesktopOverlay: async (_id: string, patch: PureClientDesktopOverlayPatch) => {
        patches.push(patch)
        return true
      }
    }
    vi.stubGlobal('window', { api: { session } })
    const streams = createFakeLayoutStreams()
    mocks.streams = streams
    const store = harness.mirroredStore()
    const file = {
      filePath: '/srv/draft.txt',
      relativePath: 'draft.txt',
      worktreeId: WT,
      language: 'plaintext'
    }
    const key = pureClientDraftTabKey(WT, file.filePath)
    if (mode !== 'offline') {
      harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    }
    if (mode === 'refused') {
      harness.install(store)
      const layout = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
      streams.send(
        streams.openTo(ENV),
        senderSnapshot(mainLayoutFrameSender(), { [WT]: { ...layout, editorFiles: [file] } }, 1)
      )
      await settle()
    }
    if (mode !== 'offline') {
      const prev = store.getState().runtimeStatusByEnvironmentId.get(ENV)!
      store.setState({
        runtimeStatusByEnvironmentId: new Map([
          [
            ENV,
            {
              ...prev,
              snapshot: {
                ...prev.snapshot!,
                verification: 'blocked',
                transport: 'disconnected',
                ...(mode === 'held' ? { retired: true, heldAtLaunch: true } : {})
              }
            }
          ]
        ])
      })
      await settle()
    }
    const openFiles = [
      { ...file, id: 'f1', mode: 'edit' as const, isDirty: true, runtimeEnvironmentId: ENV }
    ]
    if (mode !== 'refused') {
      store.setState({ openFiles, editorDrafts: { f1: 'from last run' } })
      setPureClientPartitionFrozen(ENV, true)
      harness.install(store)
    }
    patches.length = 0
    store.setState({
      openFiles,
      editorDrafts: { f1: 'typed' }
    })
    expect(await flushPureClientDesktopOverlays()).toBe(true)
    expect(patches.at(-1)?.draftsSet?.[key]?.dirtyDraftContent).toBe('typed')
    store.getState().markFileDirty('f1', false)
    store.getState().clearEditorDraft('f1')
    expect(await flushPureClientDesktopOverlays()).toBe(true)
    expect(patches.at(-1)?.draftsEnded).toContain(key)
    store.getState().markFileDirty('f1', true)
    store.getState().setEditorDraft('f1', 'kept if tab vanishes')
    expect(await flushPureClientDesktopOverlays()).toBe(true)
    patches.length = 0
    store.setState({ openFiles: [], editorDrafts: {} })
    expect(await flushPureClientDesktopOverlays()).toBe(true)
    expect(patches.flatMap((patch) => patch.draftsRemove ?? [])).not.toContain(key)
  }
)
