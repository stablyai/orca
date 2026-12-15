// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'sonner'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import type { BotOpenFileTarget } from '../../../../shared/window-ownership/bot-open-request'
import * as routing from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import { applyBotOpenRequest } from './bot-open-routing-listener'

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
vi.mock('@/lib/bot-catalog', () => ({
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
function receive(overrides: Partial<BotOpenFileTarget> = {}) {
  return applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: 'folder:wrong',
    target: { kind: 'file', path: '/bot/notes.md', confined: true, ...overrides }
  })
}
beforeEach(() => {
  vi.mocked(readHostBots).mockReturnValue([fixtureCos])
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: fixtureCos.folderWorkspaceId, name: 'Home', folderPath: '/bot' })
    ],
    settings: createGlobalSettingsFixture({ openLinksInApp: false })
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each(['activity', 'settings'] as const)(
  'switches from %s to the focused file in the bot home',
  async (activeView) => {
    const frames = await drawTabsFromMain(useAppStore)
    onTestFinished(frames.close)
    for (const [name, kind] of [
      ['notes.md', 'editor'],
      ['report.html', 'browser']
    ] as const) {
      useAppStore.setState({ activeView, activeWorktreeId: null })
      await receive({
        path: `/bot/${name}`,
        destination: kind === 'browser' ? 'orca-browser' : 'editor'
      })
      await frames.settle()
      const state = useAppStore.getState()
      expect(state.activeWorktreeId).toBe(home)
      expect(state.activeView).toBe('terminal')
      expect(selectFocusedTab(state, home)).toMatchObject({ contentType: kind, label: name })
    }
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
    expect(Boolean(deps.confineToWorktree)).toBe(confined)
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
