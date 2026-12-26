import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { openMovedProjectChat } from './structured-chat-moved-project'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: call
}))
vi.mock(
  '@/runtime/native-chat/host-capabilities/structured-chat-host-permission',
  async (load) => ({
    ...(await load<object>()),
    readStructuredChatHostPermissionVerdict: async () => ({ kind: 'allowed' })
  })
)

const HOST = 'runtime:wsl%3Aqarun'
const KEY = 'folder:f1'
const OLD_DRAFT = structuredAgentSessionDraftScopeKey('old-chat')
const initial = useAppStore.getState()
const open = () =>
  openMovedProjectChat({ workspaceKey: KEY, hostId: HOST, agent: 'claude', sessionId: 'old-chat' })
const newChats = () => useAppStore.getState().unifiedTabsByWorktree[KEY] ?? []
const draftOf = (sessionId: string) =>
  readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId)).text

beforeEach(() => {
  useAppStore.setState({
    ...initial,
    folderWorkspaces: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the owner fields are read.
      { id: 'f1', projectGroupId: 'g', folderPath: '/home/u/fw', executionHostId: HOST } as never
    ]
  })
  updateNativeChatComposerDraft(
    OLD_DRAFT,
    {
      text: 'typed text',
      owner: { workspaceId: KEY, executionHostId: 'local' }
    },
    'immediate'
  )
})

afterEach(() => {
  call.mockReset()
})

it('keeps the typed text in the old chat until the host has started the new one', async () => {
  let started = (): void => {}
  const gate = new Promise<void>((resolve) => {
    started = resolve
  })
  call.mockImplementation(async (_target, method) => {
    if (method === 'agentSession.createSupport') {
      return { supported: true }
    }
    await gate
    return {
      ok: true,
      value: { sessionId: newChats()[0]!.entityId, fence: 1, page: { submissions: [] } }
    }
  })
  const opened = open()
  await open()
  expect(newChats()).toHaveLength(1)
  expect(draftOf('old-chat')).toBe('typed text')
  started()
  await opened
  expect(draftOf('old-chat')).toBe('')
  expect(draftOf(newChats()[0]!.entityId)).toBe('typed text')
})

it('keeps the typed text in the old chat when the host refuses the new one', async () => {
  call.mockResolvedValue({ supported: false })
  await open()
  expect(draftOf('old-chat')).toBe('typed text')
})

it('keeps the typed text in the old chat when the host cannot be reached', async () => {
  call.mockRejectedValue(new Error('unreachable'))
  await open()
  expect(draftOf('old-chat')).toBe('typed text')
})
