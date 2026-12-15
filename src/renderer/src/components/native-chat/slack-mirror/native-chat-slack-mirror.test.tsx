// @vitest-environment happy-dom
import { Activity, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import { useNativeChatSlackMirror } from './native-chat-slack-mirror'

const hostLink = vi.hoisted(() => ({ mirror: true }))
const readFolderFromHost = vi.hoisted(() => vi.fn())
vi.mock('@/store/folder-workspaces/folder-workspace-host-read', () => ({ readFolderFromHost }))

function link(mirror: boolean): ExternalConversationLink {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields
  return {
    source: 'slack',
    externalId: 'T1:C1:1700000000.000100',
    sessionId: 's1',
    bot: { botId: 'b1', kind: 'bot' },
    mirror
  } as ExternalConversationLink
}

function botOn(hostId: ExecutionHostId): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields
  const bot = { id: 'b1', hostId: 'local', name: 'Helper', folderWorkspaceId: 'home' } as Bot
  return stampBotHost(hostId, bot)
}

beforeEach(() => {
  hostLink.mirror = true
  readFolderFromHost.mockReset()
  readFolderFromHost.mockImplementation(async () => ({
    id: 'home',
    externalConversations: [link(hostLink.mirror)]
  }))
})

async function settle(): Promise<void> {
  await act(async () => {})
}

// #60426: the Slack switch and post states live on the host's links, which only a threads notice announces.
it('reads its own link on show and on its host threads notice, leaving the store catalog alone', async () => {
  const folderWorkspaces = useAppStore.getState().folderWorkspaces
  const hostId = toRuntimeExecutionHostId('env-1')
  const bot = botOn(hostId)
  const view = renderHook(() => useNativeChatSlackMirror(bot, 's1', true))
  await settle()
  expect(readFolderFromHost).toHaveBeenCalledTimes(1)
  expect(readFolderFromHost).toHaveBeenLastCalledWith('home', 'env-1')
  expect(view.result.current?.link.mirror).toBe(true)

  hostLink.mirror = false
  emitBotsChangedWindowEvent(hostId, { kinds: ['chats'] })
  emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, { kinds: ['threads'] })
  emitBotsChangedWindowEvent(hostId, { botIds: ['b2'], kinds: ['threads'] })
  await settle()
  expect(readFolderFromHost).toHaveBeenCalledTimes(1)

  emitBotsChangedWindowEvent(hostId, { kinds: ['threads'] })
  await settle()
  expect(readFolderFromHost).toHaveBeenCalledTimes(2)
  expect(view.result.current?.link.mirror).toBe(false)
  expect(useAppStore.getState().folderWorkspaces).toBe(folderWorkspaces)
  view.unmount()
})

it('reads what a hidden tab missed once its Activity shows it again', async () => {
  let mode: 'visible' | 'hidden' = 'visible'
  const view = renderHook(
    () => useNativeChatSlackMirror(botOn(LOCAL_EXECUTION_HOST_ID), 's1', true),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <Activity mode={mode}>{children}</Activity>
      )
    }
  )
  await settle()
  expect(readFolderFromHost).toHaveBeenLastCalledWith('home', null)
  expect(view.result.current?.link.mirror).toBe(true)

  mode = 'hidden'
  view.rerender()
  hostLink.mirror = false
  emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, { kinds: ['threads'] })
  await settle()
  expect(readFolderFromHost).toHaveBeenCalledTimes(1)

  mode = 'visible'
  view.rerender()
  await settle()
  expect(readFolderFromHost).toHaveBeenCalledTimes(2)
  expect(view.result.current?.link.mirror).toBe(false)
  view.unmount()
})

it('shows a Slack thread linked while the chat is open', async () => {
  let linked = false
  readFolderFromHost.mockImplementation(async () => ({
    id: 'home',
    externalConversations: linked ? [link(true)] : []
  }))
  const view = renderHook(() =>
    useNativeChatSlackMirror(botOn(LOCAL_EXECUTION_HOST_ID), 's1', true)
  )
  await settle()
  expect(view.result.current).toBeNull()

  linked = true
  emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, { kinds: ['threads'] })
  await settle()
  expect(readFolderFromHost).toHaveBeenCalledTimes(2)
  expect(view.result.current?.link.mirror).toBe(true)
  view.unmount()
})
