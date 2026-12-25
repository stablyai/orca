// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { routeBotOpen, type RoutableBotHome } from '@/lib/workspace/ownership/route-bot-open'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../../../shared/agent-session/agent-session-attachments'
import { NativeChatLinkClickContext } from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { nativeChatLinkActions } from '@/components/native-chat/links/actions/native-chat-link-target-actions'
import { nativeChatImageFileLinkContext } from '@/components/native-chat/media/images/native-chat-markdown-image-owner'
import { useNativeChatFileLinkClick } from '@/components/native-chat/links/actions/use-native-chat-file-link-click'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { useBotGroupFileContexts } from '../BotGroupTranscriptOwner'
import { BotItemCommentFiles } from './BotItemCommentFiles'
import {
  BotItemRoomContext,
  useBotItemFileContext,
  useBotItemViewFileContext,
  useBotItemWebLinkSource
} from './bot-item-link-context'
import { handleBotItemFileLinkClick } from './bot-item-file-open'
import { useNativeChatLinkClick } from '@/components/native-chat/links/actions/use-native-chat-link-actions'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import * as links from '@/lib/browser/navigation/http-link-destinations'

const sibling = { ...fixtureCos, id: 'sibling', folderWorkspaceId: 'other' }
vi.mock('@/lib/bot-catalog-snapshot', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readHostBots: () => [fixtureCos, sibling]
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: async () => ({ isDirectory: false, escapesWorktree: false })
}))
vi.mock('@/components/terminal-pane/host-files/terminal-host-workspace-file', () => ({
  resolveHostWorkspaceFile: async () => null
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const openBot = vi.fn(async () => ({ ok: true }))
const select = vi.fn(async () => true)
const openFileForLink = vi.fn(async () => null)
const attachment = `/data/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/notes.md`
const home = 'folder:fw-cos'
function ownership(workspaceKey = home, tab = false) {
  vi.stubGlobal('api', {
    ownership: { openBot, select, ...(tab ? { windowKind: 'tab', windowKey: 'tab-a' } : {}) }
  })
  setWindowOwnershipSnapshot(
    {
      claims: tab
        ? [
            {
              windowKey: 'tab-a',
              windowNumber: 3,
              claims: [{ kind: 'group', hostId: 'local', workspaceKey, groupId: 'g' }]
            }
          ]
        : [],
      ownerByWorkspace: { [workspaceIdentityOf('local', workspaceKey)]: 'window-b' }
    },
    { hydrated: true }
  )
}
beforeEach(() => {
  vi.clearAllMocks()
  ownership()
  useAppStore.setState({
    openFileForLink,
    activeView: 'activity',
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-cos', name: 'Home', folderPath: '/home/bot' }),
      makeFolderWorkspace({ id: 'other', name: 'Other', folderPath: '/other' })
    ]
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  vi.unstubAllGlobals()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each(['other window', 'owned', 'tab share', 'visible workspace', 'system'])(
  'routes an Item URL to its browser owner (%s)',
  (scenario) => {
    const url = 'https://example.org/pull/7'
    const local = vi.spyOn(links, 'openRoutedHttpLink').mockImplementation(() => {})
    ownership(scenario === 'owned' ? 'folder:other' : home, scenario === 'tab share')
    const visible = scenario === 'visible workspace'
    useAppStore.setState({
      activeView: visible ? 'terminal' : 'activity',
      activeWorktreeId: visible ? 'folder:other' : null,
      settings: createGlobalSettingsFixture({
        terminalLinkClickBehavior: 'open',
        openLinksInApp: scenario !== 'system',
        openLinksInAppInBackground: true
      })
    })
    function CommentLink() {
      const context = useBotItemFileContext(fixtureCos)
      const click = useNativeChatLinkClick(
        context?.fileLinkContext ?? null,
        vi.fn(),
        { current: null },
        useBotItemWebLinkSource(fixtureCos.hostId)
      )
      return (
        <a href={url} onClick={(event) => click?.(event, url)}>
          PR
        </a>
      )
    }
    fireEvent.click(render(<CommentLink />).getByRole('link'))
    if (scenario === 'other window') {
      expect(openBot).toHaveBeenCalledExactlyOnceWith({
        botId: fixtureCos.id,
        homeWorkspaceKey: home,
        hostId: 'local',
        target: { kind: 'web', url, background: true }
      })
      expect(local).not.toHaveBeenCalled()
    } else {
      expect(openBot).not.toHaveBeenCalled()
      expect(local).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          worktreeId: visible ? 'folder:other' : home,
          forceDestination: scenario === 'system' ? 'system' : 'orca'
        })
      )
    }
  }
)

it('routes image actions from the visible workspace or the remote bot home', async () => {
  const url = 'https://example.org/diagram.png'
  const local = vi.spyOn(links, 'openRoutedHttpLink').mockImplementation(() => {})
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: 'folder:other',
    settings: createGlobalSettingsFixture({
      openLinksInApp: true,
      openLinksInAppInBackground: true
    })
  })
  const { result } = renderHook(() => useBotItemViewFileContext(fixtureCos))
  const item = result.current!
  const context = nativeChatImageFileLinkContext({ ...item, isVisible: true })
  await nativeChatLinkActions(url, context)?.primary.run()
  expect(local).toHaveBeenCalledWith(url, expect.objectContaining({ worktreeId: 'folder:other' }))
  expect(openBot).not.toHaveBeenCalled()

  useAppStore.setState({ activeView: 'activity' })
  await nativeChatLinkActions(url, context)?.primary.run()
  expect(openBot).toHaveBeenCalledExactlyOnceWith({
    botId: fixtureCos.id,
    homeWorkspaceKey: home,
    hostId: 'local',
    target: { kind: 'web', url, background: true }
  })
  expect(local).toHaveBeenCalledTimes(1)
})

function Comment({ request }: { request?: (row: LinkActionRequest) => void }) {
  const context = useBotItemFileContext(fixtureCos)
  const click = useNativeChatFileLinkClick(context?.fileLinkContext ?? null, request)
  return (
    <NativeChatLinkClickContext.Provider value={click}>
      <BotItemCommentFiles paths={[attachment]} />
    </NativeChatLinkClickContext.Provider>
  )
}

it.each(['direct', 'popover'])(
  'routes a comment attachment through the %s action',
  async (mode) => {
    const rows: LinkActionRequest[] = []
    const view = render(
      <Comment request={mode === 'popover' ? (row) => rows.push(row) : undefined} />
    )
    fireEvent.click(view.getByRole('link'))
    if (mode === 'popover') {
      expect(rows[0].primary.label).toBe('Open file')
      await rows[0].primary.run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect.soft(select).not.toHaveBeenCalled()
    expect.soft(openFileForLink).not.toHaveBeenCalled()
    expect(openBot).toHaveBeenCalledExactlyOnceWith({
      hostId: 'local',
      botId: fixtureCos.id,
      homeWorkspaceKey: home,
      target: { kind: 'file', path: attachment, confined: false }
    })
  }
)

it('sends the heading of an Item link to the window that owns the bot', async () => {
  const href = createNativeChatFileHref('plan.md', 'location', '%EC%98%88%EC%82%B0')
  function ItemLink() {
    const context = useBotItemFileContext(fixtureCos)
    const click = useNativeChatFileLinkClick(context?.fileLinkContext ?? null)
    return (
      <a href={href} onClick={(event) => click?.(event, href)}>
        Budget
      </a>
    )
  }
  fireEvent.click(render(<ItemLink />).getByRole('link'))
  await vi.waitFor(() =>
    expect(openBot).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        target: {
          kind: 'file',
          path: '/home/bot/plan.md',
          markdownAnchor: '%EC%98%88%EC%82%B0',
          confined: false
        }
      })
    )
  )
})

it('keeps the item context stable and ordinary group chat local', () => {
  useAppStore.setState({
    folderWorkspaces: [
      ...useAppStore.getState().folderWorkspaces,
      makeFolderWorkspace({
        id: 'other',
        name: 'Paired',
        folderPath: '/srv/other',
        executionHostId: 'runtime:paired'
      })
    ]
  })
  const initialProps: RoutableBotHome = fixtureCos
  const { result, rerender } = renderHook(
    (bot: RoutableBotHome) => ({
      item: useBotItemFileContext(bot),
      group: useBotGroupFileContexts([], bot, '').get(bot.id)
    }),
    { initialProps }
  )
  const first = result.current.item
  expect(first?.fileLinkContext.openInOwnerWindow).toBeTypeOf('function')
  expect(result.current.group?.fileLinkContext.openInOwnerWindow).toBeUndefined()
  rerender({ ...fixtureCos })
  expect(result.current.item).toBe(first)
  rerender({ ...fixtureCos, folderWorkspaceId: sibling.folderWorkspaceId })
  expect(result.current.item?.fileLinkContext.worktreeId).toBe('folder:other')
  expect(result.current.item).not.toBe(first)
  const local = result.current.item
  rerender({
    ...fixtureCos,
    folderWorkspaceId: sibling.folderWorkspaceId,
    hostId: 'runtime:paired'
  })
  expect(result.current.item).not.toBe(local)
  expect(result.current.item?.fileLinkContext.runtimeEnvironmentId).toBe('paired')
})

it.each([
  ['notes.md', home, 'tab'],
  ['/other/notes.md', 'folder:other', 'tab'],
  ['/other/notes.md', 'folder:other', 'local'],
  ['/other/notes.md', 'folder:other', 'remote']
])('opens %s in its %s workspace (%s)', async (path, key, owner) => {
  ownership(owner === 'local' ? home : key, owner === 'tab')
  function Chip() {
    const context = useBotItemFileContext(fixtureCos)
    return (
      <button onClick={(e) => context && handleBotItemFileLinkClick(path, context, e, null)}>
        Open
      </button>
    )
  }
  fireEvent.click(render(<Chip />).getByRole('button'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  if (owner === 'remote') {
    expect(openBot).toHaveBeenCalledWith({
      hostId: 'local',
      botId: sibling.id,
      homeWorkspaceKey: key,
      target: { kind: 'file', path, confined: true }
    })
    expect(openFileForLink).not.toHaveBeenCalled()
  } else {
    expect(openBot).not.toHaveBeenCalled()
    expect(openFileForLink.mock.calls[0]?.at(0)).toMatchObject({ worktreeId: key })
  }
})

it.each([
  ['a member file', 'notes.md', '/home/bot/notes.md', false],
  ['a comment attachment', attachment, attachment, false],
  ['a member on another host', 'notes.md', '/home/bot/notes.md', true],
  ['no room file outside the member folder', '../room/notes.md', null, false]
])("opens %s from a group's panel beside the room", async (_, path, filePath, remote) => {
  const room: RoutableBotHome = {
    id: 'room',
    hostId: remote ? 'runtime:paired' : 'local',
    folderWorkspaceId: 'fw-room'
  }
  useAppStore.setState({
    folderWorkspaces: [
      ...useAppStore.getState().folderWorkspaces,
      makeFolderWorkspace({ id: 'fw-room', name: 'Room', folderPath: '/home/room' })
    ]
  })
  function Open() {
    const context = useBotItemFileContext(fixtureCos)
    const click = useNativeChatFileLinkClick(context?.fileLinkContext ?? null)
    return path === attachment ? (
      <NativeChatLinkClickContext.Provider value={click}>
        <BotItemCommentFiles paths={[path]} />
      </NativeChatLinkClickContext.Provider>
    ) : (
      <a onClick={(e) => context && handleBotItemFileLinkClick(path, context, e, null)}>Open</a>
    )
  }
  const view = render(
    <BotItemRoomContext value={room}>
      <Open />
    </BotItemRoomContext>
  )
  fireEvent.click(view.getByText(/notes\.md|Open/))
  await new Promise((resolve) => setTimeout(resolve, 0))
  if (!filePath) {
    expect(toast.error).toHaveBeenCalledWith("../room/notes.md isn't in this bot's folder")
    expect(openFileForLink).not.toHaveBeenCalled()
  } else if (!remote) {
    expect(openBot).not.toHaveBeenCalled()
    expect(openFileForLink.mock.calls[0]?.at(0)).toMatchObject({
      worktreeId: 'folder:fw-room',
      filePath
    })
  } else {
    expect(openFileForLink).not.toHaveBeenCalled()
    expect(openBot).toHaveBeenCalledWith(expect.objectContaining({ homeWorkspaceKey: home }))
  }
})

it("keeps a paired group's member files in the member's folder, which can read them", () => {
  const paired = 'runtime:paired' as const
  useAppStore.setState({
    folderWorkspaces: ['fw-cos', 'fw-room'].map((id) =>
      makeFolderWorkspace({ id, folderPath: `/home/${id}`, executionHostId: paired })
    )
  })
  const room: RoutableBotHome = { id: 'room', hostId: paired, folderWorkspaceId: 'fw-room' }
  const { result } = renderHook(() => useBotItemFileContext({ ...fixtureCos, hostId: paired }), {
    wrapper: ({ children }) => <BotItemRoomContext value={room}>{children}</BotItemRoomContext>
  })
  expect(result.current?.fileLinkContext.worktreeId).toBe(home)
})

it.each(['reject', 'refuse'])(
  'keeps a failed file open visible in the sender (%s)',
  async (failure) => {
    if (failure === 'reject') {
      openBot.mockRejectedValueOnce(new Error('closed'))
    } else {
      openBot.mockResolvedValueOnce({ ok: false })
    }
    fireEvent.click(render(<Comment />).getByRole('link'))
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't open notes.md"))
    expect(select).not.toHaveBeenCalled()
  }
)

it('still selects the workspace for rejected chat and item opens', async () => {
  for (const target of [
    { kind: 'item', uid: 'item' },
    { kind: 'chat', sessionId: 'session' }
  ] as const) {
    openBot.mockResolvedValueOnce({ ok: false })
    const result = vi.fn()
    routeBotOpen(fixtureCos, target, result)
    await Promise.resolve()
    expect(result).toHaveBeenCalledWith(false)
  }
  expect(select).toHaveBeenCalledTimes(2)
})
