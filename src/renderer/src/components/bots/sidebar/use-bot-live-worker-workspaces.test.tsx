// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { botSidebarChatFoldTimes } from '#shared/bots/sidebar/bot-sidebar-older-chats'
import { useBotLiveWorkerWorkspaces } from './use-bot-live-worker-workspaces'

const chat = (chatId: string, running: BotChatTreeChat['running']): BotChatTreeChat => ({
  chatId,
  title: chatId,
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  tab: true,
  running,
  runningTotal: running.length,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0
})

it('keeps the chat over an added worker workspace out of "older"', () => {
  const worktree = makeWorktree({ id: 'x', repoId: 'repo', hostId: 'local' })
  useAppStore.setState({ worktreesByRepo: { repo: [worktree] } })
  const worker = { key: 'w', title: 'w', state: 'running' as const, startedAt: 1, worktreeId: 'x' }
  const chats = [chat('starter', [worker]), chat('holder', [])]
  const childrenOf = (): [] => []
  const { result } = renderHook(() =>
    useBotLiveWorkerWorkspaces('local', chats, [], [], childrenOf)
  )

  const foldTimes = botSidebarChatFoldTimes(chats, {
    focusedAt: new Map(),
    heldSessionIds: new Set(),
    heldLineIds: new Set(['x']),
    readChats: chats,
    workspaces: result.current.all,
    workspaceChats: { x: 'holder' },
    childrenOf,
    identityOf: (line) => line.id
  })

  expect(foldTimes.get('holder')).toBe(Number.POSITIVE_INFINITY)
})
