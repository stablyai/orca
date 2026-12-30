// @vitest-environment happy-dom
// A remote reply whose staged file is still uploading: the production sender holds the reservation
// while the upload runs. Whatever happens in that window, the reply keeps its quote, comes back
// through the real hand-back with a strip that names no message, and nothing records which
// message it answered.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { Bot } from '#shared/bot-types'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  BotItemChatContext,
  ITEM_NODE,
  useBotItemReferenceCheck
} from '../../bot-items/bot-item-reference'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import { dispatchStructuredAgentSessionComposerCommand } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'
import {
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionSends
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'

type SentBody = { blocks: { type: string; text?: string }[] }
type Upload = { finish: () => void; fail: () => void }

const mocks = vi.hoisted(() => {
  // Each upload waits here, at the transport boundary, until the test settles it.
  const uploads: Upload[] = []
  return {
    call: vi.fn(
      (
        _target: unknown,
        _method: string,
        _params: { clientOperationId?: string; body?: SentBody }
      ): Promise<unknown> => new Promise(() => {})
    ),
    uploads
  }
})

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports: vi.fn(async () => true)
}))
vi.mock('@/components/bots/items/list/use-bot-items', () => ({
  showBotItem: async (bot: { id: string }, uid: string) => ({
    item: { uid, owner: { botId: bot.id }, number: 7, title: 'Export' }
  })
}))
vi.mock('@/store/native-chat/drafts/native-chat-draft-attachment-staging', async (load) => ({
  ...(await load<object>()),
  hasNativeChatStagedFiles: () => true,
  // A remote host keeps staged files elsewhere: preparing rewrites their paths in the message.
  captureNativeChatStagedInput: () => ({
    release: () => {},
    prepare: <T extends { text: string }>(input: T): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        mocks.uploads.push({
          finish: () =>
            resolve({
              ...input,
              text: input.text.replaceAll('/local/', '/host/uploads/')
            }),
          fail: () => reject(new Error('upload failed'))
        })
      })
  })
}))
vi.mock('@/lib/agent-session/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

const SESSION = 'reply'
// The structured chat's own message box, where the sender hands a returned message back.
const scope = 'agent-session:reply'
const excerpt = 'Updated the three cards.\nThe Continue button is blue now.'
const words = 'Check /local/spec.md here'
const ORIGINAL = 'm-original'

function composer(bot: Bot | null = null) {
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    // As the chat's send hook does: the production sender reserves the send, then prepares it.
    send: (text, attachments, request) => {
      const sent = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: { kind: 'local' },
        text,
        attachments: attachments.map(({ path }) => ({ path, previewUri: '' })),
        ...(request?.prepareAttachments ? { prepareAttachments: request.prepareAttachments } : {}),
        ...(request?.botItems ? { botItems: request.botItems } : {}),
        ...(request?.replyCustody ? { replyCustody: request.replyCustody } : {})
      })
      if (!sent) {
        return false
      }
      if (request?.onSettled) {
        void sent.outcome.then(request.onSettled)
      }
      return true
    },
    dispatchCommand: (text) =>
      dispatchStructuredAgentSessionComposerCommand(text, {
        agent: 'codex',
        snapshot: [],
        invokeAction: async () => true,
        setOption: async () => true
      }),
    optionsSurface: {
      getSnapshot: () => [],
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    },
    optionSnapshot: [],
    onError: vi.fn(),
    runtime: 'remote',
    sessionId: SESSION,
    runtimeEnvironmentId: null
  }
  function useSender() {
    const draft = useNativeChatDraft(scope, () => false)
    const { checkItems } = useBotItemReferenceCheck({
      draftScopeKey: scope,
      disabled: false,
      structuredTransport: transport
    })
    return useNativeChatStructuredComposerSend({
      checkItems,
      agent: 'codex',
      draftScopeKey: scope,
      imageAttachments: [],
      structuredTransport: transport,
      isComposing: () => false,
      classifySend: () => 'chat',
      clearSkillOrigin: vi.fn(),
      setDraft: draft.setDraft,
      setCaret: vi.fn()
    })
  }
  return renderHook(useSender, {
    wrapper: ({ children }) => (
      <BotItemChatContext.Provider value={bot}>{children}</BotItemChatContext.Provider>
    )
  }).result
}

function fixture() {
  const sender = composer()
  /** Sends `text` from the message box; by default with a Reply just picked on ORIGINAL, or with
   *  `{ pick: false }` with whatever reply the box already holds. */
  return async (
    text = words,
    {
      pick = true,
      attachments = []
    }: { pick?: boolean; attachments?: { id: string; path: string; previewUrl?: string }[] } = {}
  ): Promise<void> => {
    if (pick) {
      setNativeChatReplyTarget(scope, {
        id: 'reply-live',
        messageId: ORIGINAL,
        author: 'agent',
        excerpt
      })
    }
    await act(async () => {
      expect(await sender.current(text, attachments)).toBe(true)
    })
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }
  })
}

const textOf = (body: SentBody | undefined): string =>
  (body?.blocks ?? [])
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')

const dispatchedBodies = (): string[] =>
  mocks.call.mock.calls
    .filter((call) => call[1] === 'agentSession.send')
    .map((call) => textOf(call[2].body))

/** No stored value anywhere names the message the reply answered. */
function storedIdentity(): string[] {
  return Array.from(
    { length: localStorage.length },
    (_, index) => localStorage.key(index) ?? ''
  ).filter((key) => (localStorage.getItem(key) ?? '').includes(ORIGINAL))
}

/** The message box after a hand-back: the user's words, and a strip that keeps the quote but names no message. */
function expectReturned(): void {
  expect(readNativeChatComposerDraft(scope).text).toBe(words)
  expect(readNativeChatReplyTarget(scope)).toMatchObject({
    messageId: '',
    excerpt
  })
}

describe('a staged reply while its upload is pending', () => {
  beforeEach(async () => {
    localStorage.clear()
    mocks.call.mockReset()
    mocks.uploads.length = 0
    mocks.call.mockImplementation(
      (_target, method: string, params: { clientOperationId?: string }) =>
        method === 'agentSession.send'
          ? Promise.resolve({
              ok: true,
              replayed: false,
              fence: 4,
              cursor: { epoch: 'e', sequence: 1 },
              value: {
                clientMessageId: params.clientOperationId,
                submission: {
                  clientMessageId: params.clientOperationId,
                  dispatchState: 'accepted',
                  submittedAt: 1
                }
              }
            })
          : new Promise(() => {})
    )
    noteStructuredAgentSessionFence(SESSION, 4)
    resetNativeChatReplyTargetsForTests()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    cleanup()
    clearNativeChatComposerDraftsForTests()
  })

  it('sends only the replacement item when the previous check finishes during its lookup', async () => {
    const first = Promise.withResolvers<boolean>()
    const next = Promise.withResolvers<boolean>()
    vi.mocked(structuredAgentSessionHostSupports)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise)
    const sender = composer(makeBot({ id: 'bot' }))
    const text = 'Item #7'
    const replacement = '22222222-1234-4234-8234-222222222222'
    const submit = (uid: string) => {
      const attrs = { owner: 'local\u0000bot', uid, number: 7, token: text, title: 'Export' }
      const document = { type: 'doc', content: [{ type: ITEM_NODE, attrs }] }
      updateNativeChatComposerDraft(scope, { text, document }, 'immediate')
      return sender.current(text)
    }
    await act(async () => {
      const old = submit('11111111-1234-4234-8234-111111111111')
      const current = submit(replacement)
      first.resolve(true)
      expect(await old).toBe(false)
      expect(readNativeChatComposerDraft(scope).text).toBe(text)
      const duplicate = sender.current(text)
      next.resolve(true)
      expect(await current).toBe(true)
      expect(await duplicate).toBe(false)
    })
    expect(readNativeChatComposerDraft(scope).text).toBe('')
    expect(getStructuredAgentSessionPendingSends(SESSION)).toMatchObject([
      { body: { botItemRefs: [{ number: 7, uid: replacement }] } }
    ])
  })

  it('comes back with its quote when stopped mid-upload, and a late upload neither sends nor records', async () => {
    const send = fixture()
    await send()
    stopStructuredAgentSessionSends(SESSION)
    await flush()
    expectReturned()
    mocks.uploads[0]!.finish()
    await flush()
    expect(dispatchedBodies()).toEqual([])
    expectReturned()
    expect(storedIdentity()).toEqual([])
  })

  it.each(['uploading', 'failed'] as const)(
    'hands an unissued %s upload back on pagehide so a fresh reload recovers the draft without sending',
    async (uploadState) => {
      const send = fixture()
      const photo = '/local/photo.png'
      // Type before sending so the draft persistence pagehide listener installs first, matching real use.
      updateNativeChatComposerDraft(
        scope,
        { text: words, images: [{ id: 'img-1', path: photo }] },
        'immediate'
      )
      await send(words, { pick: false, attachments: [{ id: 'img-1', path: photo }] })
      if (uploadState === 'failed') {
        mocks.uploads[0]!.fail()
        await flush()
      }
      expect(getStructuredAgentSessionPendingSends(SESSION)).toMatchObject([
        { uploadState, issued: false }
      ])
      expect(readNativeChatComposerDraft(scope).text).toBe('')

      // Simulate renderer teardown where async IndexedDB cannot commit before the window exits.
      const uncommittable = createMemoryNativeChatComposerDraftStorage()
      uncommittable.write = () => new Promise(() => {})
      setNativeChatComposerDraftStorageForTests(uncommittable)

      window.dispatchEvent(new Event('pagehide'))
      window.dispatchEvent(new Event('pagehide'))
      mocks.uploads[0]!.finish()
      await flush()
      expect(dispatchedBodies()).toEqual([])
      expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])

      // Fresh renderer reload: new module instances get a new run id and hydrate from empty IDB + localStorage journal.
      cleanup()
      resetStructuredAgentSessionSendsForTests()
      clearNativeChatComposerDraftsForTests()
      vi.resetModules()
      const [draftLoad, draftReset, draftStorage, draftStore, staging] = await Promise.all([
        import('@/store/native-chat/drafts/native-chat-composer-draft-load'),
        import('@/store/native-chat/drafts/native-chat-draft-reset'),
        import('@/store/native-chat/drafts/native-chat-composer-draft-storage'),
        import('@/store/native-chat/drafts/native-chat-composer-draft-store'),
        import('@/store/native-chat/drafts/native-chat-draft-attachment-staging')
      ])
      try {
        draftStorage.setNativeChatComposerDraftStorageForTests(
          draftStorage.createMemoryNativeChatComposerDraftStorage()
        )
        await draftLoad.hydrateNativeChatComposerDrafts()

        const restored = draftStore.readNativeChatComposerDraft(scope)
        expect(restored.text).toBe(words)
        expect(restored.images).toMatchObject([{ path: photo }])
        expect(staging.hasRestoredNativeChatDraftPaths(scope)).toBe(true)
      } finally {
        draftReset.clearNativeChatComposerDraftsForTests()
      }
    }
  )
})
