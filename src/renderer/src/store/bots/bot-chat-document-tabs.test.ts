import { expect, it, vi } from 'vitest'
import type { BotChatDocuments } from '../../../../shared/bots/bot-chat-documents'
import type { StoreObserverHost } from '../store-observer-installers'
import type { AppState } from '../types'
import { installBotChatDocumentTabs, showSelectedBotChatNote } from './bot-chat-document-tabs'

const botFolder = 'test-bot'
const workspaceId = `folder:${botFolder}`
const homeFolder = '/fixture'
const resultList = `${homeFolder}/결과물.md`
const homeNote = `${homeFolder}/home-note.md`
const sideNote = `${homeFolder}/side-note.md`
const mocks = vi.hoisted(() => ({
  rpc: vi.fn<() => Promise<{ documents: BotChatDocuments }>>(),
  open: vi.fn(),
  documentsGroup: vi.fn<() => string>()
}))

vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: mocks.rpc }))
vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readHostBots: () => [{ id: 'test-bot-id', folderWorkspaceId: botFolder }],
  subscribeToBotChanges: () => () => {}
}))
vi.mock('@/components/editor/external-changes/watching/source-control-watch-consumers', () => ({
  registerEditorWatchConsumer: () => () => {}
}))
vi.mock('./bot-chat-document-placement', () => ({
  botDocumentRelativePath: (path: string) => path.slice(homeFolder.length + 1),
  closeBotDocumentViews: vi.fn(),
  documentsGroup: mocks.documentsGroup,
  enforceBrowserOrder: vi.fn(),
  fileChangeIsResults: (path: string) => path === resultList,
  notePathMatchesSession: vi.fn(),
  openDocument: mocks.open,
  restoreChatSplit: () => false,
  samePath: (a: string, b: string) => a === b
}))

function documents(bodyPath: string, resultsRevision: string) {
  return {
    documents: {
      bodyPath,
      resultsRevision,
      resultsListPath: resultList,
      homeFolder,
      legacyHomeSessionId: null
    }
  }
}

it('keeps a chat selection across competing results loads and restores views on workspace entry', async () => {
  const tabs = ['home', 'side'].map((id) => ({
    id,
    entityId: `${id}-session`,
    groupId: 'left',
    contentType: 'agent-session',
    agentSessionAgent: 'codex'
  }))
  const listeners: Parameters<StoreObserverHost['subscribe']>[0][] = []
  let storeState: AppState
  const change = (tab: string, activeWorkspace: string | null = workspaceId, right = true) => {
    const previous = storeState
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mocked placement and store actions restrict reads to the fixture fields below.
    storeState = {
      activeWorktreeId: activeWorkspace,
      activeGroupIdByWorktree: { [workspaceId]: 'left' },
      groupsByWorktree: {
        [workspaceId]: [{ id: 'left', activeTabId: tab }, ...(right ? [{ id: 'right' }] : [])]
      },
      unifiedTabsByWorktree: { [workspaceId]: tabs },
      getTab: (id: string) => tabs.find((item) => item.id === id)
    } as unknown as AppState
    for (const listener of listeners) {
      listener(storeState, previous)
    }
  }
  const store: StoreObserverHost = {
    getState: () => storeState,
    subscribe: (listener) => {
      listeners.push(listener)
      return () => {}
    }
  }

  const subscribed = vi.fn()
  vi.stubGlobal('window', { api: { fs: { onFsChanged: subscribed } } })
  try {
    change('home')
    mocks.documentsGroup.mockReturnValue('right')
    mocks.rpc.mockResolvedValueOnce(documents(homeNote, 'initial'))
    installBotChatDocumentTabs(store)
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2))
    mocks.open.mockClear()
    const notifyFileChange = () =>
      subscribed.mock.calls[0][0]({
        worktreePath: homeFolder,
        events: [{ kind: 'modify', absolutePath: resultList }]
      })

    const selection = Promise.withResolvers<ReturnType<typeof documents>>()
    const refresh = Promise.withResolvers<ReturnType<typeof documents>>()
    mocks.rpc.mockReturnValueOnce(selection.promise).mockReturnValueOnce(refresh.promise)
    change('side')
    await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2))
    notifyFileChange()
    await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(3))
    selection.resolve(documents(sideNote, 'initial'))
    refresh.resolve(documents(sideNote, 'new'))
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2))
    expect(mocks.open).toHaveBeenNthCalledWith(1, store, expect.anything(), sideNote, true)
    expect(mocks.open).toHaveBeenNthCalledWith(2, store, expect.anything(), resultList, false)
    mocks.open.mockClear()

    mocks.rpc.mockResolvedValueOnce(documents(sideNote, 'newer'))
    notifyFileChange()
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1))
    expect(mocks.open).toHaveBeenCalledWith(store, expect.anything(), resultList, true)
    mocks.open.mockClear()

    change('side', null)
    await Promise.resolve()
    mocks.rpc.mockResolvedValueOnce(documents(sideNote, 'newer'))
    change('side')
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2))
    expect(mocks.open).toHaveBeenCalledWith(store, expect.anything(), resultList, false)
    mocks.open.mockClear()

    change('side', workspaceId, false)
    mocks.documentsGroup.mockReturnValue('new-right')
    showSelectedBotChatNote(store, { id: 'side', worktreeId: workspaceId })
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith(
      store,
      expect.objectContaining({ groupId: 'new-right' }),
      sideNote,
      true
    )
  } finally {
    vi.unstubAllGlobals()
  }
})
