// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'sonner'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import {
  beginLinkOpenRequest,
  currentLinkOpenTurn,
  subscribeLinkOpenRequests,
  takeLinkOpenOrder
} from '@/lib/links/link-open-request'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import type {
  BotOpenFileTarget,
  BotOpenRequest
} from '../../../../shared/window-ownership/bot-open-request'
import * as routing from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import {
  beginPdfReaderIntent,
  recordPdfReaderMovement,
  registerPdfReader
} from '@/components/editor/pdf/pdf-reader-intent'
import { applyBotOpenRequest } from './bot-open-routing-listener'
import * as browser from '@/lib/browser/navigation/http-link-routing'
import {
  setWindowOwnershipSnapshot,
  startWindowOwnershipClientSync
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await orig())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await orig())
)
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/bot-catalog', async (orig) => ({
  ...(await orig<object>()),
  readHostBots: vi.fn(),
  refreshBotHost: vi.fn(async () => {})
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: async () => ({ isDirectory: false, escapesWorktree: false })
}))
vi.mock('@/components/terminal-pane/host-files/terminal-host-workspace-file', () => ({
  resolveHostWorkspaceFile: async () => null
}))

const home = 'folder:fw-cos'
it.each(['secondary', 'other'])(
  'checks the initial %s claim before opening a routed URL',
  async (owner) => {
    const initial = Promise.withResolvers<WindowOwnershipSnapshot>()
    const open = vi.spyOn(browser, 'openOwnedHttpLink').mockReturnValue('orca-browser')
    vi.stubGlobal('api', {
      ...window.api,
      ownership: {
        windowKey: 'secondary',
        windowKind: 'workspace',
        get: () => initial.promise,
        onChanged: () => () => {}
      }
    })
    const unsubs: (() => void)[] = []
    onTestFinished(() => {
      unsubs.forEach((unsubscribe) => unsubscribe())
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
      vi.unstubAllGlobals()
    })
    startWindowOwnershipClientSync(unsubs)
    const opening = applyBotOpenRequest({
      botId: fixtureCos.id,
      hostId: 'local',
      homeWorkspaceKey: home,
      target: { kind: 'web', url: 'https://example.org/', background: false }
    })
    await vi.waitFor(() => expect(readHostBots).toHaveBeenCalled())
    initial.resolve({
      claims: [
        { windowKey: owner, claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: home }] }
      ],
      ownerByWorkspace: { [workspaceIdentityOf('local', home)]: owner }
    })
    await opening
    expect(open).toHaveBeenCalledTimes(owner === 'secondary' ? 1 : 0)
    expect(toast.error).toHaveBeenCalledTimes(owner === 'secondary' ? 0 : 1)
  }
)

it('opens a routed web link once in the current home and rejects a stale home', async () => {
  const open = vi.spyOn(browser, 'openOwnedHttpLink').mockReturnValue('orca-browser')
  const request: BotOpenRequest = {
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'web', url: 'https://example.org/pull/7', background: false }
  }
  await applyBotOpenRequest(request)
  expect(open).toHaveBeenCalledWith(
    'https://example.org/pull/7',
    expect.objectContaining({
      worktreeId: home,
      forceInApp: true,
      sourceOwner: { kind: 'local' }
    })
  )
  expect(toast.error).not.toHaveBeenCalled()
  await applyBotOpenRequest({ ...request, homeWorkspaceKey: 'folder:stale' })
  expect(open).toHaveBeenCalledTimes(1)
  expect(toast.error).toHaveBeenCalledTimes(1)
})
const folder = makeFolderWorkspace({
  id: fixtureCos.folderWorkspaceId,
  name: 'Home',
  folderPath: '/bot'
})
const ready = { workspaceSessionReady: true, terminalStartupRestorationReady: true }
function receive(
  overrides: Partial<BotOpenFileTarget> = {},
  hostId: BotOpenRequest['hostId'] = 'local'
) {
  return applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId,
    homeWorkspaceKey: 'folder:wrong',
    target: { kind: 'file', path: '/bot/notes.md', confined: true, ...overrides }
  })
}
beforeEach(() => {
  vi.mocked(readHostBots).mockReturnValue([fixtureCos])
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    settings: createGlobalSettingsFixture({ openLinksInApp: false })
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('blocks a local Item URL before it reaches a selected paired twin of the bot folder', async () => {
  const call = vi.fn().mockRejectedValue(new Error('Unexpected paired request'))
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      call,
      prepareBrowserClientHostPlacement: async () => ({ kind: 'server' })
    }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const status = createCompatibleRuntimeStatusResponse('paired').result
  useAppStore.setState({
    activeWorktreeId: home,
    activeWorkspaceExecutionHostId: 'runtime:paired',
    folderWorkspaces: [
      folder,
      { ...folder, executionHostId: 'runtime:paired', folderPath: '/srv/bot' }
    ],
    runtimeStatusByEnvironmentId: new Map([['paired', { status, checkedAt: 1 }]])
  })
  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'web', url: 'https://example.org/private', background: false }
  })
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), {
      description: 'Link open was blocked.'
    })
  )
  expect(call).not.toHaveBeenCalled()
})

async function expectFocusedFile(name: string, contentType: 'editor' | 'browser') {
  await vi.waitFor(() => {
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(home)
    expect(state.activeView).toBe('terminal')
    expect(selectFocusedTab(state, home)).toMatchObject({ contentType, label: name })
  })
}

it.each([
  ['activity', 'notes.md', 'editor'],
  ['settings', 'notes.md', 'editor'],
  ['activity', 'report.html', 'orca-browser'],
  ['settings', 'report.html', 'orca-browser'],
  ['activity', 'source.html', 'editor']
] as const)('switches from %s to %s in the requested %s', async (activeView, name, destination) => {
  const frames = await drawTabsFromMain(useAppStore)
  onTestFinished(frames.close)
  useAppStore.setState({
    activeView,
    activeWorktreeId: null,
    settings: createGlobalSettingsFixture({ openLinksInApp: destination === 'editor' })
  })
  await receive({ path: `/bot/${name}`, destination })
  await expectFocusedFile(name, destination === 'editor' ? 'editor' : 'browser')
})

it.each([true, false])(
  'defers a pending file until startup settles (hydration succeeded: %s)',
  async (hydrationSucceeded) => {
    useAppStore.setState({
      folderWorkspaces: [],
      workspaceSessionReady: false,
      terminalStartupRestorationReady: false
    })
    const pending = receive()
    await Promise.resolve()
    expect(readHostBots).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    useAppStore.setState({ folderWorkspaces: [folder], workspaceSessionReady: true })
    const frames = await drawTabsFromMain(useAppStore)
    onTestFinished(frames.close)
    expect(readHostBots).not.toHaveBeenCalled()
    useAppStore.setState({ hydrationSucceeded, terminalStartupRestorationReady: true })
    await pending
    await expectFocusedFile('notes.md', 'editor')
    expect(toast.error).not.toHaveBeenCalled()
  }
)

it.each([true, false])(
  'rebuilds file scope and preserves the position (confined %s)',
  async (confined) => {
    const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
    await receive({ confined, line: 8, column: 3 })
    expect(open).toHaveBeenCalledWith(
      '/bot/notes.md',
      8,
      3,
      expect.objectContaining({ worktreeId: home, worktreePath: '/bot', hostFileOnly: true })
    )
    const deps = open.mock.calls[0][3]
    expect(Boolean(deps.confineTo)).toBe(confined)
    expect(deps.openInOwnerWindow).toBeUndefined()
  }
)
it.each(['bot', 'folder'])('reports a missing %s in the receiving window', async (missing) => {
  if (missing === 'bot') {
    vi.mocked(readHostBots).mockReturnValue([])
  } else {
    useAppStore.setState({ folderWorkspaces: [] })
  }
  await receive()
  if (missing === 'bot') {
    expect(refreshBotHost).toHaveBeenCalledWith('local')
  }
  expect(toast.error).toHaveBeenCalledWith("Couldn't open notes.md")
})
it('refuses a confined file outside the resolved home', async () => {
  const open = vi.spyOn(routing, 'openDetectedFilePath')
  await receive({ path: '/elsewhere/notes.md' })
  expect(open).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("isn't in this bot's folder"))
})

it.each([true, false])('loads a missing paired home once (found: %s)', async (found) => {
  const hostId = 'runtime:paired'
  vi.mocked(readHostBots).mockReturnValue([stampBotHost(hostId, fixtureCos)])
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  const fetchFolderWorkspaces = vi.fn(async () => {
    if (found) {
      useAppStore.setState({
        folderWorkspaces: [folder, { ...folder, executionHostId: hostId, folderPath: '/srv/bot' }]
      })
    }
  })
  useAppStore.setState({ fetchFolderWorkspaces })
  await receive({ path: '/srv/bot/notes.md' }, hostId)
  expect(fetchFolderWorkspaces).toHaveBeenCalledExactlyOnceWith({ runtimeEnvironmentId: 'paired' })
  if (found) {
    expect(open).toHaveBeenCalledWith(
      '/srv/bot/notes.md',
      null,
      null,
      expect.objectContaining({ worktreePath: '/srv/bot', runtimeEnvironmentId: 'paired' })
    )
    expect(toast.error).not.toHaveBeenCalled()
  } else {
    expect(open).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith("Couldn't open notes.md")
  }
})

it('discards a delayed bot refresh when a newer file opens', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  const older = receive()
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalled())
  await receive({ path: '/bot/new.md' })
  refresh.resolve()
  await older
  expect(open).toHaveBeenCalledExactlyOnceWith('/bot/new.md', null, null, expect.anything())
  expect(toast.error).not.toHaveBeenCalled()
})

it.each(['home', 'item'] as const)(
  'opens the bot home for a %s open taken before its workspaces load',
  async (kind) => {
    useAppStore.setState({
      workspaceSessionReady: false,
      folderWorkspaces: [],
      activeWorktreeId: null
    })
    const opening = applyBotOpenRequest({
      botId: fixtureCos.id,
      hostId: 'local',
      homeWorkspaceKey: home,
      target: kind === 'home' ? { kind } : { kind, uid: 'item-1' }
    })
    expect(readHostBots).not.toHaveBeenCalled()
    useAppStore.setState({ ...ready, folderWorkspaces: [folder] })
    await opening
    expect(useAppStore.getState().activeWorktreeId).toBe(home)
  }
)

it('drops a stale self delivery before it cancels a newer link turn', async () => {
  beginLinkOpenRequest()
  const oldTurn = currentLinkOpenTurn()
  const newer = beginLinkOpenRequest()
  const notify = vi.fn()
  const stop = subscribeLinkOpenRequests(notify)
  await applyBotOpenRequest({
    hostId: 'local',
    homeWorkspaceKey: home,
    botId: fixtureCos.id,
    target: { kind: 'file', path: '/synthetic/report.pdf', pdfPage: 14, confined: true },
    pdfPageHandle: 'synthetic',
    pdfPageSourceTurn: oldTurn
  })
  expect(newer()).toBe(true)
  expect(notify).not.toHaveBeenCalled()
  stop()
})

it('keeps the newer reader intent when an older routed page open is applied late', async () => {
  const watchRevocation = vi.fn(() => () => {})
  vi.stubGlobal('api', { ...window.api, ownership: { onPdfPageOpenRevoked: watchRevocation } })
  const unregister = registerPdfReader('report', 'view')
  onTestFinished(() => {
    unregister()
    vi.unstubAllGlobals()
  })
  const olderOrder = takeLinkOpenOrder()
  const newer = beginPdfReaderIntent(beginLinkOpenRequest())
  await applyBotOpenRequest(
    {
      hostId: 'local',
      homeWorkspaceKey: home,
      botId: fixtureCos.id,
      target: { kind: 'file', path: '/bot/report.pdf', pdfPage: 14, confined: true },
      pdfPageHandle: 'synthetic'
    },
    olderOrder
  )
  recordPdfReaderMovement('report', 'view')
  expect(newer.hasMoved('report', 'view')).toBe(true)
  expect(watchRevocation).not.toHaveBeenCalled()
  newer.dispose()
})

it('latches matching revocation during real workspace readiness and bot resolution', async () => {
  const notices = new Set<(handle: string) => void>()
  vi.stubGlobal('api', {
    ...window.api,
    ownership: {
      onPdfPageOpenRevoked: (callback: (handle: string) => void) => {
        notices.add(callback)
        return () => notices.delete(callback)
      },
      claimPdfPageOpen: async () => true,
      releasePdfPageClaim: async () => {},
      finishPdfPageClaim: async () => {}
    }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  useAppStore.setState({ workspaceSessionReady: false })
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([]).mockReturnValue([fixtureCos])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'file', path: '/bot/report.pdf', pdfPage: 14, confined: true },
    pdfPageHandle: 'synthetic'
  })
  expect(notices.size).toBe(1)
  notices.forEach((notify) => notify('unrelated'))
  expect(notices.size).toBe(1)
  useAppStore.setState({ workspaceSessionReady: true })
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalled())
  notices.forEach((notify) => notify('synthetic'))
  expect(notices.size).toBe(0)
  refresh.resolve()
  await opening
  expect(open).toHaveBeenCalledTimes(1)
  const deps = open.mock.calls[0][3]
  expect(deps.pdfPageClaim?.isClaimValid()).toBe(false)
  deps.pdfReaderIntent?.dispose()
})

it('cleans an early claim when a newer link supersedes readiness', async () => {
  const notices = new Set<(handle: string) => void>()
  vi.stubGlobal('api', {
    ...window.api,
    ownership: {
      onPdfPageOpenRevoked: (callback: (handle: string) => void) => {
        notices.add(callback)
        return () => notices.delete(callback)
      },
      claimPdfPageOpen: async () => true,
      releasePdfPageClaim: async () => {},
      finishPdfPageClaim: async () => {}
    }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  useAppStore.setState({ workspaceSessionReady: false })
  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'file', path: '/bot/report.pdf', pdfPage: 14, confined: true },
    pdfPageHandle: 'synthetic'
  })
  expect(notices.size).toBe(1)
  beginLinkOpenRequest()
  expect(notices.size).toBe(0)
  useAppStore.setState({ workspaceSessionReady: true })
  await opening
  expect(open).not.toHaveBeenCalled()
})

it('keeps an unrevoked claim through preparation and cleans a failed open', async () => {
  const notices = new Set<(handle: string) => void>()
  vi.stubGlobal('api', {
    ...window.api,
    ownership: {
      onPdfPageOpenRevoked: (callback: (handle: string) => void) => {
        notices.add(callback)
        return () => notices.delete(callback)
      },
      claimPdfPageOpen: async () => true,
      releasePdfPageClaim: async () => {},
      finishPdfPageClaim: async () => {}
    }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  const request: BotOpenRequest = {
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'file', path: '/bot/report.pdf', pdfPage: 14, confined: true },
    pdfPageHandle: 'synthetic'
  }
  await applyBotOpenRequest(request)
  expect(open).toHaveBeenCalledTimes(1)
  const deps = open.mock.calls[0][3]
  expect(deps.pdfPageClaim?.isClaimValid()).toBe(true)
  expect(notices.size).toBe(1)
  deps.pdfReaderIntent?.dispose()
  expect(notices.size).toBe(0)
  vi.mocked(readHostBots).mockReturnValue([])
  await applyBotOpenRequest(request)
  expect(notices.size).toBe(0)
})
