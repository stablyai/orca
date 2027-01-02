// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { openBotChatTab } from '@/components/bots/chats/bot-session-open'
import { beginItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import { beginBotItemQuestionOpen } from '@/components/bots/items/opening/bot-item-question-chat-target'
import { openBotHome, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { BotOpenRequest, BotOpenTarget } from '#shared/window-ownership/bot-open-request'
import { applyBotOpenRequest } from './bot-open-routing-listener'
import { noteRoutedBotOpen } from './bot-chat-open-receiver'
import { installBotOpenRoutingListener } from './window-ownership-routed-listeners'

const ownershipSync = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (orig) => ({
  ...(await orig<object>()),
  waitForInitialOwnershipSync: ownershipSync
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('@/components/bots/chats/bot-session-open', () => ({
  openBotChatTab: vi.fn(async () => true)
}))
vi.mock('@/lib/bot-hosts', async (orig) => ({
  ...(await orig<object>()),
  callBotRpc: vi.fn(async () => ({}))
}))
vi.mock('@/lib/bot-catalog', async (orig) => ({
  ...(await orig<object>()),
  readHostBots: vi.fn(),
  refreshBotHost: vi.fn(async () => {}),
  openBotHome: vi.fn(() => true)
}))

const request = (target: BotOpenTarget): BotOpenRequest => ({
  botId: fixtureCos.id,
  hostId: 'local',
  homeWorkspaceKey: `folder:${fixtureCos.folderWorkspaceId}`,
  target
})
const question = (questionId: string) =>
  request({
    kind: 'chat',
    sessionId: 'chat',
    question: { itemUid: 'item', questionId }
  })
const openedQuestions = () =>
  vi.mocked(openBotChatTab).mock.calls.map((call) => call[4]?.questionId ?? null)

function restoreApi(api: PropertyDescriptor | undefined): void {
  if (api) {
    Object.defineProperty(window, 'api', api)
  } else {
    Reflect.deleteProperty(window, 'api')
  }
}

function clearDetachedRecovery(): void {
  const cleanup: (() => void)[] = []
  installBotOpenRoutingListener(cleanup)
  cleanup.forEach((stop) => stop())
}

beforeEach(() => {
  ownershipSync.mockResolvedValue(undefined)
  vi.mocked(readHostBots).mockReturnValue([fixtureCos])
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  useAppStore.setState({ workspaceSessionReady: true, terminalStartupRestorationReady: true })
})

it.each(['handler load', 'workspace startup', 'ownership sync'] as const)(
  'keeps a newer workspace selection while a routed question waits for %s',
  async (phase) => {
    let moved = false
    const order = takeLinkOpenOrder()
    const sync = Promise.withResolvers<void>()
    if (phase === 'workspace startup') {
      useAppStore.setState({ workspaceSessionReady: false })
    }
    if (phase === 'ownership sync') {
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
      ownershipSync.mockReturnValueOnce(sync.promise)
    }
    if (phase === 'handler load') {
      moved = true
      useAppStore.setState({ activeWorktreeId: 'chosen' })
    }
    const opening = applyBotOpenRequest(question('old'), order, () => moved)
    if (phase === 'ownership sync') {
      await vi.waitFor(() => expect(ownershipSync).toHaveBeenCalled())
    }
    moved = true
    useAppStore.setState({ activeWorktreeId: 'chosen', workspaceSessionReady: true })
    sync.resolve()
    await opening
    expect(useAppStore.getState().activeWorktreeId).toBe('chosen')
    expect(openedQuestions()).toEqual([])
    expect(toast.info).not.toHaveBeenCalled()
    await applyBotOpenRequest(question('new'), takeLinkOpenOrder(), () => false)
    expect(openedQuestions()).toEqual(['new'])
  }
)

it('allows a routed question through an automatic workspace restore', async () => {
  useAppStore.setState({ workspaceSessionReady: false })
  const opening = applyBotOpenRequest(question('restored'), takeLinkOpenOrder(), () => false)
  runAsAutomaticWorkspaceOpen(() => {
    useAppStore.setState({ activeWorktreeId: 'restored', workspaceSessionReady: true })
  })
  await opening
  expect(openedQuestions()).toEqual(['restored'])
})

it('does not let a stale delayed question cancel a newer waiting question', async () => {
  useAppStore.setState({ workspaceSessionReady: false })
  const oldOrder = takeLinkOpenOrder()
  const newer = applyBotOpenRequest(question('newer'), takeLinkOpenOrder(), () => false)
  await applyBotOpenRequest(question('older'), oldOrder, () => true)
  useAppStore.setState({ workspaceSessionReady: true })
  await newer
  expect(openedQuestions()).toEqual(['newer'])
})

it('keeps a workspace selection made after a question reaches the window listener', async () => {
  let receive: ((value: BotOpenRequest) => void) | undefined
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ownership: { onBotOpen: (listener: typeof receive) => ((receive = listener), () => {}) }
    }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    receive?.(question('old'))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    useAppStore.setState({ activeWorktreeId: 'chosen' })
    receive?.(question('new'))
    await vi.waitFor(() => expect(openedQuestions()).toEqual(['new']))
    expect(toast.info).not.toHaveBeenCalled()
  } finally {
    unsubs.forEach((stop) => stop())
    if (api) {
      Object.defineProperty(window, 'api', api)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
})

it('offers a non-action recovery notice for an ambiguous buffered question and clears it on a newer question', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ownership: { consumePendingBotOpen: () => pending.promise } }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    pending.resolve(question('ambiguous'))
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
    expect(toast.info).toHaveBeenCalledWith(
      'Show in chat',
      expect.objectContaining({ id: 'pending-bot-question-failed', description: 'Try again' })
    )
    expect(openedQuestions()).toEqual([])
    beginBotItemQuestionOpen()
    expect(toast.dismiss).toHaveBeenCalledWith('pending-bot-question-failed')
  } finally {
    unsubs.forEach((stop) => stop())
    restoreApi(api)
  }
})

it.each(['local first', 'remote first'] as const)(
  'reports an ambiguous buffered question when the %s question came first',
  async (order) => {
    const pending = Promise.withResolvers<BotOpenRequest | null>()
    const api = Object.getOwnPropertyDescriptor(window, 'api')
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ownership: { consumePendingBotOpen: () => pending.promise } }
    })
    const unsubs: (() => void)[] = []
    try {
      installBotOpenRoutingListener(unsubs)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
      if (order === 'remote first') {
        pending.resolve(question('remote'))
      }
      beginBotItemQuestionOpen()
      if (order === 'local first') {
        pending.resolve(question('remote'))
      }
      await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
      expect(openedQuestions()).toEqual([])
    } finally {
      unsubs.forEach((stop) => stop())
      restoreApi(api)
    }
  }
)

it('shows only one notice for duplicate buffered deliveries and dismisses it on later input', async () => {
  const first = Promise.withResolvers<BotOpenRequest | null>()
  const second = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  const unsubs: (() => void)[] = []
  try {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ownership: { consumePendingBotOpen: () => first.promise } }
    })
    installBotOpenRoutingListener(unsubs)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ownership: { consumePendingBotOpen: () => second.promise } }
    })
    installBotOpenRoutingListener(unsubs)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    first.resolve(question('same'))
    second.resolve(question('same'))
    await Promise.all([first.promise, second.promise])
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }))
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith('pending-bot-question-failed')
    expect(openedQuestions()).toEqual([])
  } finally {
    unsubs.forEach((stop) => stop())
    restoreApi(api)
  }
})

it('keeps the replacement listener notice when the older listener is disposed', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  const old: (() => void)[] = []
  const replacement: (() => void)[] = []
  try {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ownership: { onBotOpen: () => () => {} } }
    })
    installBotOpenRoutingListener(old)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ownership: { consumePendingBotOpen: () => pending.promise } }
    })
    installBotOpenRoutingListener(replacement)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    pending.resolve(question('ambiguous'))
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
    old.forEach((stop) => stop())
    expect(toast.dismiss).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }))
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith('pending-bot-question-failed')
  } finally {
    replacement.forEach((stop) => stop())
    restoreApi(api)
  }
})

it('dismisses an ambiguous question notice when a routed item is accepted', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ownership: { consumePendingBotOpen: () => pending.promise } }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    pending.resolve(question('ambiguous'))
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
    noteRoutedBotOpen(request({ kind: 'item', uid: 'item' }), takeLinkOpenOrder())
    expect(toast.dismiss).toHaveBeenCalledWith('pending-bot-question-failed')
  } finally {
    unsubs.forEach((stop) => stop())
    restoreApi(api)
  }
})

it('reports an ambiguous question consumed after its listener was disposed', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ownership: { consumePendingBotOpen: () => pending.promise } }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    unsubs.forEach((stop) => stop())
    pending.resolve(question('ambiguous'))
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
    expect(openedQuestions()).toEqual([])
  } finally {
    restoreApi(api)
    clearDetachedRecovery()
  }
})

it('lets a newer routed question replace an ambiguous buffered question', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  let receive: ((value: BotOpenRequest) => void) | undefined
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ownership: {
        consumePendingBotOpen: () => pending.promise,
        onBotOpen: (listener: typeof receive) => ((receive = listener), () => {})
      }
    }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    receive?.(question('newer'))
    pending.resolve(question('older'))
    await vi.waitFor(() => expect(openedQuestions()).toEqual(['newer']))
    expect(toast.info).not.toHaveBeenCalled()
  } finally {
    unsubs.forEach((stop) => stop())
    restoreApi(api)
  }
})

it('opens a buffered question after an automatic restore without input', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ownership: { consumePendingBotOpen: () => pending.promise } }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    runAsAutomaticWorkspaceOpen(() => useAppStore.setState({ activeWorktreeId: 'restored' }))
    pending.resolve(question('restored'))
    await vi.waitFor(() => expect(openedQuestions()).toEqual(['restored']))
    expect(toast.info).not.toHaveBeenCalled()
  } finally {
    unsubs.forEach((stop) => stop())
    restoreApi(api)
  }
})

it('does not open a consumed question after a replacement listener observes newer input', async () => {
  const pending = Promise.withResolvers<BotOpenRequest | null>()
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ownership: { consumePendingBotOpen: () => pending.promise } }
  })
  const first: (() => void)[] = []
  const next: (() => void)[] = []
  try {
    installBotOpenRoutingListener(first)
    first.forEach((stop) => stop())
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ownership: { onBotOpen: () => () => {} } }
    })
    installBotOpenRoutingListener(next)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    pending.resolve(question('older'))
    await pending.promise
    await Promise.resolve()
    expect(openedQuestions()).toEqual([])
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
  } finally {
    next.forEach((stop) => stop())
    restoreApi(api)
  }
})

it('reports a consumed question if the listener is disposed before its handler loads', async () => {
  let receive: ((value: BotOpenRequest) => void) | undefined
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ownership: { onBotOpen: (listener: typeof receive) => ((receive = listener), () => {}) }
    }
  })
  const unsubs: (() => void)[] = []
  try {
    installBotOpenRoutingListener(unsubs)
    receive?.(question('consumed'))
    unsubs.forEach((stop) => stop())
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalledOnce())
    expect(openedQuestions()).toEqual([])
  } finally {
    restoreApi(api)
    clearDetachedRecovery()
  }
})
afterEach(() => {
  vi.clearAllMocks()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('yields to a question clicked in this window while the bot loads', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const opening = applyBotOpenRequest(question('routed'), takeLinkOpenOrder())
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalled())
  beginBotItemQuestionOpen()
  refresh.resolve()
  await opening
  expect(openBotChatTab).not.toHaveBeenCalled()
  expect(toast.info).not.toHaveBeenCalled()
})

it('does not let an older routed chat that loads late cover a newer question', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const older = applyBotOpenRequest(
    request({ kind: 'chat', sessionId: 'other' }),
    takeLinkOpenOrder()
  )
  await applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  refresh.resolve()
  await older
  expect(openedQuestions()).toEqual(['newer'])
})

it('does not let an older routed item waiting for startup cover a newer question', async () => {
  useAppStore.setState({ workspaceSessionReady: false })
  const older = applyBotOpenRequest(request({ kind: 'item', uid: 'older' }), takeLinkOpenOrder())
  const newer = applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  useAppStore.setState({ workspaceSessionReady: true })
  await Promise.all([older, newer])
  expect(openedQuestions()).toEqual(['newer'])
  expect(openBotHome).not.toHaveBeenCalled()
})

it('does not let the answering chat of an item opened earlier cover a newer question', async () => {
  const follow = beginItemChatFollow(fixtureCos, 'item', true)
  await applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  follow?.show()
  expect(follow).toBeDefined()
  expect(openedQuestions()).toEqual(['newer'])
  expect(callBotRpc).not.toHaveBeenCalled()
})

it('keeps a waiting question when newer input drops the item clicked after it', async () => {
  useAppStore.setState({ workspaceSessionReady: false })
  const waiting = applyBotOpenRequest(question('waiting'), takeLinkOpenOrder())
  const dropped = applyBotOpenRequest(
    request({ kind: 'item', uid: 'dropped', followChat: true }),
    takeLinkOpenOrder(),
    () => true
  )
  useAppStore.setState({ workspaceSessionReady: true })
  await Promise.all([waiting, dropped])
  expect(openedQuestions()).toEqual(['waiting'])
  expect(openBotHome).not.toHaveBeenCalled()
})
