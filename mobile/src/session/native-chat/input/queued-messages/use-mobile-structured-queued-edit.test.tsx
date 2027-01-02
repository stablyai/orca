import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { translate } from '../../../../i18n/mobile-i18n'
import { mountFixture } from '../../../../test-support/mount-fixture'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type * as DraftPersistence from '../../composer/drafts/mobile-native-chat-draft-persistence'
import { readMobileNativeChatDraft } from '../../composer/drafts/mobile-native-chat-draft-table'
import { mobileQueuedMessageCards } from './mobile-structured-queued-message-cards'
import { useMobileStructuredQueuedEdit } from './use-mobile-structured-queued-edit'

const box = vi.hoisted(() => ({ stored: true }))
vi.mock('../../composer/drafts/mobile-native-chat-draft-persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof DraftPersistence>()),
  saveMobileNativeChatDraft: () => {},
  flushMobileNativeChatDraftSave: async () => box.stored
}))

type Args = Parameters<typeof useMobileStructuredQueuedEdit>[0]
let queuedEdit: ReturnType<typeof useMobileStructuredQueuedEdit>
function Chat(args: Args): null {
  queuedEdit = useMobileStructuredQueuedEdit(args)
  return null
}

const queued: AgentSessionQueuedMessage = {
  messageId: 'queued',
  position: 0,
  state: 'waiting',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Delete the tests' }] }
}

/** Changes the queued message in `scope`, goes to another chat, and returns what the computer was asked from then on. */
async function changeAndLeave(
  scope: string,
  { message = queued, holds = 'held' }: { message?: AgentSessionQueuedMessage; holds?: string } = {}
): Promise<string[]> {
  const asked: string[] = []
  const client = mountFixture<RpcClient>({
    sendRequest: async (method, params) => {
      const wire = JSON.stringify(params)
      const action = /"action":"(\w+)"/.exec(wire)?.[1]
      asked.push(action ?? `${method.split('.')[1]} fence ${/Fence":(\d+)/.exec(wire)?.[1]}`)
      const result = action
        ? { status: action === 'acquire' && asked.length > 1 ? holds : 'held' }
        : { ok: true, value: { deleted: true } }
      return { id: '1', ok: true, result, _meta: { runtimeId: 'r' } }
    }
  })
  const args: Args = {
    sessionKey: scope,
    sessionId: 'session',
    client,
    chatActive: true,
    enabled: true,
    composerScopeKey: scope,
    messages: [message],
    cards: mobileQueuedMessageCards([message], [], translate, { chatAgent: 'claude' }),
    fence: 7,
    mutate: async () => ({ status: 'rejected' }),
    remove: async () => false,
    appendComposerText: undefined,
    onSendError: () => {}
  }
  let view: ReactTestRenderer | undefined
  act(() => {
    view = create(createElement(Chat, args))
  })
  await act(async () => void (await queuedEdit.begin('queued')))
  act(() => queuedEdit.editor?.change('Do NOT delete the tests'))
  const before = asked.length
  const other = { sessionKey: 'other', composerScopeKey: 'other', messages: null, cards: [] }
  await act(async () => view?.update(createElement(Chat, { ...args, ...other, fence: 9 })))
  await act(async () => vi.waitFor(() => expect(asked).toContain('release')))
  act(() => view?.unmount())
  return asked.slice(before)
}

afterEach(() => {
  box.stored = true
})

it('replaces a queued message whose unsaved change went to the chat box', async () => {
  expect(await changeAndLeave('replaced')).toEqual([
    'acquire',
    'queuedMessageDelete fence 7',
    'release'
  ])
  expect(readMobileNativeChatDraft('replaced')?.text).toBe('Do NOT delete the tests')
})

it('keeps the queued message when the chat box is not stored, or it is no longer the one edited', async () => {
  const kept = ['acquire', 'release']
  box.stored = false
  expect(await changeAndLeave('not-stored')).toEqual(kept)
  box.stored = true
  expect(await changeAndLeave('changed', { holds: 'changed' })).toEqual(kept)
  const fromAgent = { ...queued, targetAgent: 'codex' as const }
  expect(await changeAndLeave('other-agent', { message: fromAgent })).toEqual(['release'])
})
