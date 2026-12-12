// @vitest-environment happy-dom
// A remote reply whose staged file is still uploading: the production sender holds the reservation
// while the upload runs. Whatever happens in that window, the reply keeps its quote, comes back
// through the real hand-back with a strip that names no message, and nothing records which
// message it answered.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../drafts/native-chat-composer-draft-storage'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import { dispatchStructuredAgentSessionComposerCommand } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'
import {
  cancelNativeChatReplyTarget,
  nativeChatReplyTargetFromSentText,
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from '../reply/native-chat-reply-target'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { withNativeChatReplyContext } from '../reply/native-chat-reply-quote'
import {
  dropStructuredAgentSessionSends,
  pendingStructuredAgentSessionSendSettlement,
  resetStructuredAgentSessionSendsForTests,
  retryStructuredAgentSessionPendingSend,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionSends
} from '../../session/structured/delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '../../session/structured/delivery/structured-agent-session-pending-sends'
import { recoverUnissuedStructuredUploadCheckpoints } from '../../session/structured/delivery/structured-agent-session-upload-checkpoint'
import { returnUnissuedStructuredAgentSessionUploads } from '../../session/structured/delivery/structured-agent-session-send-runtime'
import { noteStructuredAgentSessionFence } from '../../session/structured/delivery/structured-agent-session-send-attempt'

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
vi.mock('../../drafts/native-chat-draft-attachment-staging', async (load) => ({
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
vi.mock('@/components/native-chat/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

const SESSION = 'reply'
// The structured chat's own message box, where the sender hands a returned message back.
const scope = 'agent-session:reply'
const excerpt = 'Updated the three cards.\nThe Continue button is blue now.'
const words = 'Check /local/spec.md here'
const ORIGINAL = 'm-original'
const prepared = withNativeChatReplyContext(
  words,
  { author: 'agent', excerpt },
  'Codex'
).replaceAll('/local/', '/host/uploads/')

function fixture() {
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
  const hook = renderHook(() => {
    const draft = useNativeChatDraft(scope, () => false)
    return useNativeChatStructuredComposerSend({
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
  })
  /** Sends `text` from the message box; by default with a Reply just picked on ORIGINAL, or with
   *  `{ pick: false }` with whatever reply the box already holds. */
  return async (
    text = words,
    { pick = true, accepted = true }: { pick?: boolean; accepted?: boolean } = {}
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
      expect(await hook.result.current(text)).toBe(accepted)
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

function refuseStorageWrites(matches: (key: string) => boolean): void {
  const storage = localStorage
  vi.stubGlobal('localStorage', {
    get length() {
      return storage.length
    },
    key: storage.key.bind(storage),
    getItem: storage.getItem.bind(storage),
    removeItem: storage.removeItem.bind(storage),
    setItem(key: string, value: string) {
      if (matches(key)) {
        throw new DOMException('full', 'QuotaExceededError')
      }
      storage.setItem(key, value)
    }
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
    vi.unstubAllGlobals()
    cleanup()
    clearNativeChatComposerDraftsForTests()
  })

  it('keeps the failed message in the transcript for retry, and returns its quote if stopped', async () => {
    const send = fixture()
    await send()
    expect(storedIdentity()).toEqual([])
    mocks.uploads[0]!.fail()
    await flush()
    expect(getStructuredAgentSessionPendingSends(SESSION)).toMatchObject([
      { phase: 'sending', uploadState: 'failed' }
    ])
    expect(readNativeChatComposerDraft(scope).text).toBe('')
    expect(dispatchedBodies()).toEqual([])
    stopStructuredAgentSessionSends(SESSION)
    await flush()
    expectReturned()
    expect(storedIdentity()).toEqual([])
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
    'recovers an unsent %s prompt after reload without dispatching it',
    async (uploadState) => {
      await fixture()()
      if (uploadState === 'failed') {
        mocks.uploads[0]!.fail()
        await flush()
      }
      expect(getStructuredAgentSessionPendingSends(SESSION)).toMatchObject([
        { uploadState, issued: false }
      ])
      expect(readNativeChatComposerDraft(scope).text).toBe('')
      await recoverUnissuedStructuredUploadCheckpoints()
      expect(readNativeChatComposerDraft(scope).text).toBe('')
      const [pending] = getStructuredAgentSessionPendingSends(SESSION)
      const settlement = pendingStructuredAgentSessionSendSettlement(pending!.clientMessageId)
      const refusedStorage = createMemoryNativeChatComposerDraftStorage()
      refusedStorage.refuseWrites = true
      setNativeChatComposerDraftStorageForTests(refusedStorage)

      refuseStorageWrites((key) => key === 'orca:nativeChatComposerDraftJournal:v1')
      // A second pagehide finds nothing left to return. No post-pagehide write can succeed.
      returnUnissuedStructuredAgentSessionUploads()
      returnUnissuedStructuredAgentSessionUploads()
      const journalKey = 'orca:nativeChatComposerDraftJournal:v1'
      expect(localStorage.getItem(journalKey)).toBeNull()
      expect((await settlement)?.outcome).not.toBe('returned')

      mocks.uploads[0]!.finish()
      await flush()
      expect(dispatchedBodies()).toEqual([])
      expectReturned()

      cleanup()
      resetStructuredAgentSessionSendsForTests()
      clearNativeChatComposerDraftsForTests()
      setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
      resetNativeChatReplyTargetsForTests()
      await hydrateNativeChatComposerDrafts()
      await recoverUnissuedStructuredUploadCheckpoints()
      await recoverUnissuedStructuredUploadCheckpoints()
      expectReturned()
      expect(dispatchedBodies()).toEqual([])
    }
  )

  it('keeps the compose box when the durable upload backup cannot be written', async () => {
    refuseStorageWrites((key) => key.startsWith('orca:nativeChatUnissuedUpload:v1:'))
    updateNativeChatComposerDraft(scope, { text: words }, 'immediate')
    await fixture()(words, { accepted: false })
    expect(readNativeChatComposerDraft(scope).text).toBe(words)
    expect(readNativeChatReplyTarget(scope)?.messageId).toBe(ORIGINAL)
    expect(mocks.uploads).toHaveLength(0)
    expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])
  })

  it('a reservation dropped mid-upload neither sends nor records anything', async () => {
    const send = fixture()
    await send()
    dropStructuredAgentSessionSends(SESSION)
    mocks.uploads[0]!.finish()
    await flush()
    expect(dispatchedBodies()).toEqual([])
    expect(storedIdentity()).toEqual([])
  })

  it('a finished upload sends the prepared words; read back, they keep the quote and name no message', async () => {
    const send = fixture()
    await send()
    mocks.uploads[0]!.finish()
    await flush()
    expect(dispatchedBodies()).toEqual([prepared])
    returnUnissuedStructuredAgentSessionUploads()
    await recoverUnissuedStructuredUploadCheckpoints()
    expect(readNativeChatComposerDraft(scope).text).toBe('')
    expect(nativeChatReplyTargetFromSentText(prepared).target).toMatchObject({
      messageId: '',
      excerpt
    })
    expect(storedIdentity()).toEqual([])
  })

  it('an upload that leaves the words unchanged sends them as admitted, naming no message', async () => {
    const send = fixture()
    const plain = 'No files in this one'
    await send(plain)
    mocks.uploads[0]!.finish()
    await flush()
    const admittedPlain = withNativeChatReplyContext(plain, { author: 'agent', excerpt }, 'Codex')
    expect(dispatchedBodies()).toEqual([admittedPlain])
    expect(nativeChatReplyTargetFromSentText(admittedPlain).target).toMatchObject({ messageId: '' })
    expect(storedIdentity()).toEqual([])
  })

  it('a send that fails twice stays in the transcript and sends with one quote when retried', async () => {
    const send = fixture()
    await send()
    mocks.uploads[0]!.fail()
    await flush()
    const [pending] = getStructuredAgentSessionPendingSends(SESSION)
    expect(pending?.uploadState).toBe('failed')
    retryStructuredAgentSessionPendingSend(pending!.clientMessageId)
    mocks.uploads[1]!.fail()
    await flush()
    expect(getStructuredAgentSessionPendingSends(SESSION)[0]?.uploadState).toBe('failed')
    expect(dispatchedBodies()).toEqual([])
    retryStructuredAgentSessionPendingSend(pending!.clientMessageId)
    mocks.uploads[2]!.finish()
    await flush()
    expect(dispatchedBodies()).toEqual([prepared])
    expect(storedIdentity()).toEqual([])
  })

  it('a Reply picked while the upload runs stays, and the stopped words keep their quote as text', async () => {
    const send = fixture()
    await send()
    const picked = { id: 'reply-new', messageId: 'm-picked', author: 'agent' as const, excerpt }
    setNativeChatReplyTarget(scope, picked)
    mocks.uploads[0]!.fail()
    await flush()
    stopStructuredAgentSessionSends(SESSION)
    await flush()
    // The same words as the new Reply, but that one is live: the returned quote stays in the words.
    expect(readNativeChatComposerDraft(scope).text).toBe(
      withNativeChatReplyContext(words, { author: 'agent', excerpt }, 'Codex')
    )
    expect(readNativeChatReplyTarget(scope)).toMatchObject({
      id: 'reply-new',
      messageId: 'm-picked'
    })
    expect(storedIdentity()).toEqual([])
  })

  it('a Reply picked and cancelled while the upload runs keeps the returned quote in the words, with no strip', async () => {
    const send = fixture()
    await send()
    setNativeChatReplyTarget(scope, {
      id: 'reply-new',
      messageId: 'm-picked',
      author: 'agent',
      excerpt
    })
    cancelNativeChatReplyTarget(scope)
    mocks.uploads[0]!.fail()
    await flush()
    stopStructuredAgentSessionSends(SESSION)
    await flush()
    // The user dismissed their reply after this send took its own: neither comes back as a strip.
    expect(readNativeChatComposerDraft(scope).text).toBe(
      withNativeChatReplyContext(words, { author: 'agent', excerpt }, 'Codex')
    )
    expect(readNativeChatReplyTarget(scope)).toBeNull()
    expect(storedIdentity()).toEqual([])
  })

  it('a send refused after its upload finished comes back as the prepared words with their quote, naming no message', async () => {
    mocks.call.mockImplementation((_target, method: string) =>
      method === 'agentSession.send'
        ? Promise.resolve({
            ok: false,
            refusal: {
              code: 'agent_session_conflict',
              message: 'busy',
              details: { reason: 'chatStarting' }
            }
          })
        : new Promise(() => {})
    )
    const send = fixture()
    await send()
    mocks.uploads[0]!.finish()
    await flush()
    expect(dispatchedBodies()).toEqual([prepared])
    expect(readNativeChatComposerDraft(scope).text).toBe(words.replace('/local/', '/host/uploads/'))
    expect(readNativeChatReplyTarget(scope)).toMatchObject({ messageId: '', excerpt })
    expect(storedIdentity()).toEqual([])
  })
})
