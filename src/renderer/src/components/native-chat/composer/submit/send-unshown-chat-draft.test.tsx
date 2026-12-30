// @vitest-environment happy-dom
import type { RefObject } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { StructuredAgentSessionSendMutation } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { imageReferenceToken } from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  getDictationComposerTarget,
  registerDictationComposerTarget,
  retireDictationAnswer
} from '@/store/slices/dictation/dictation-composer-registry'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from '@/components/dictation/dictation-kept-recording'
import type { DictationSession } from '@/components/dictation/dictation-session-machine'
import { createDictationTranscriptDelivery } from '@/components/dictation/dictation-transcript-delivery'
import {
  useDictationQueuedSend,
  useSendAfterDictation
} from '@/components/dictation/use-dictation-queued-send'
import { noteStructuredAgentSessionFence } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useAppStore } from '@/store'
import {
  addNativeChatPendingAttachment,
  clearNativeChatPendingAttachments
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { insertNativeChatComposerDraftText } from '@/store/native-chat/drafts/native-chat-composer-draft-insertion'
import { clearDraftMemoryForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { nativeChatPastedTextToken } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import { resetStructuredAgentSessionSendsForTests } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { sendUnshownChatDraft } from './send-unshown-chat-draft'

const host = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: host.call
}))

const WORKTREE = 'repo-1::/tmp/repo'
const A = structuredAgentSessionDraftScopeKey('chat-a')
const B = structuredAgentSessionDraftScopeKey('chat-b')
const sends: { to: string; blocks: unknown }[] = []
const shownSends: string[] = []

const chatTab = (sessionId: string): Tab => ({
  id: `tab-${sessionId}`,
  entityId: sessionId,
  groupId: 'group-1',
  worktreeId: WORKTREE,
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  contentType: 'agent-session',
  label: 'Codex',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1,
  agentSessionAgent: 'codex'
})

const setDraft = (scope: string, text: string): void =>
  updateNativeChatComposerDraft(scope, { text }, 'immediate')

function hostAnswers(accepts: boolean): void {
  host.call.mockImplementation(
    async (_target, method: string, params: StructuredAgentSessionSendMutation) => {
      if (method !== 'agentSession.send') {
        return { ok: true }
      }
      sends.push({ to: params.envelope.sessionId, blocks: params.body.blocks })
      const clientMessageId = params.envelope.clientOperationId
      return accepts
        ? {
            ok: true,
            replayed: false,
            fence: 1,
            cursor: { epoch: 'e1', sequence: 2 },
            value: {
              clientMessageId,
              queued: { messageId: clientMessageId, position: 1, state: 'waiting' }
            }
          }
        : {
            ok: false,
            refusal: { code: 'agent_session_operation_invalid', message: 'refused' }
          }
    }
  )
}

/** Enter in chat A mid-dictation, then each of `shows` in turn before the words land in A's draft. */
async function pressEnterThenShow(shows: string[], words: string, confirmed = true): Promise<void> {
  const root = { current: document.createElement('div') }
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'speech', heardFinalText: true }
  }
  const deliver = createDictationTranscriptDelivery()
  const kept: DictationKeptRecording = createDictationKeptRecording(null, deliver, {})
  registerDictationComposerTarget(
    root.current,
    (text, scope = A) => {
      insertNativeChatComposerDraftText(scope, text, { dictated: true })
      return true
    },
    A
  )
  let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
  let send = (): void => {}
  function Composer({ scope }: { scope: string }): null {
    release = useDictationQueuedSend(sessionRef, { current: kept }).release
    send = useSendAfterDictation(
      root,
      () => shownSends.push(scope),
      scope,
      scope === A
        ? () =>
            sendUnshownChatDraft('codex', {
              sessionId: 'chat-a',
              worktreeId: WORKTREE,
              runtime: 'local'
            })
        : undefined
    )
    return null
  }
  const view = render(<Composer scope={A} />)
  act(() => send())
  for (const scope of shows) {
    view.rerender(<Composer scope={scope} />)
  }
  deliver(words, kept.target)
  await act(() => release(1, confirmed))
  view.unmount()
}

beforeEach(() => {
  sends.length = 0
  shownSends.length = 0
  vi.spyOn(toast, 'message').mockReturnValue('toast')
  setLocalRuntimeCapabilitiesForTests([AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY])
  noteStructuredAgentSessionFence('chat-a', 1)
  useAppStore.setState({
    unifiedTabsByWorktree: { [WORKTREE]: [chatTab('chat-a'), chatTab('chat-b')] }
  })
  setDraft(A, 'Please')
  setDraft(B, 'B draft')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetStructuredAgentSessionSendsForTests()
  clearNativeChatPendingAttachments(A)
  clearDraftMemoryForTests()
  setLocalRuntimeCapabilitiesForTests(null)
})

it('sends the landed words once, to the chat Enter was pressed in', async () => {
  hostAnswers(true)
  await pressEnterThenShow([B], 'review this')
  expect(sends).toEqual([{ to: 'chat-a', blocks: [{ type: 'text', text: 'Please review this' }] }])
  expect(shownSends).toEqual([])
  expect(readNativeChatComposerDraft(A).text).toBe('')
  expect(toast.message).not.toHaveBeenCalled()
})

it('gives the words back to that chat when its host refuses them', async () => {
  hostAnswers(false)
  await pressEnterThenShow([B], 'review this')
  expect(sends).toHaveLength(1)
  expect(shownSends).toEqual([])
  expect(readNativeChatComposerDraft(A).text).toBe('Please review this')
  expect(readNativeChatComposerDraft(B).text).toBe('B draft')
  expect(toast.message).toHaveBeenCalledTimes(1)
})

it.each([
  { name: 'a command stays a draft', draft: '/review', shows: [B], confirmed: true, toasts: 1 },
  { name: 'unconfirmed words stay a draft', draft: '', shows: [B], confirmed: false, toasts: 0 },
  {
    name: 'an unsaved paste stays a draft',
    draft: `Look at ${nativeChatPastedTextToken('11111111-1111-4111-8111-111111111111')}`,
    shows: [B],
    confirmed: true,
    toasts: 1
  }
])('$name', async ({ draft, shows, confirmed, toasts }) => {
  hostAnswers(true)
  setDraft(A, draft)
  await pressEnterThenShow(shows, 'the diff', confirmed)
  expect(sends).toEqual([])
  expect(shownSends).toEqual([])
  expect(readNativeChatComposerDraft(A).text).toBe(`${draft} the diff`.trim())
  expect(toast.message).toHaveBeenCalledTimes(toasts)
})

it('a message whose image is still attaching stays a draft', async () => {
  hostAnswers(true)
  const draft = `Look ${imageReferenceToken('img-1')}`
  setDraft(A, draft)
  addNativeChatPendingAttachment(A, { id: 'img-1', path: '', pending: true })
  await pressEnterThenShow([B], 'review this')
  expect(sends).toEqual([])
  expect(readNativeChatComposerDraft(A).text).toBe(`${draft} review this`)
  expect(toast.message).toHaveBeenCalledTimes(1)
})

it('back in the chat before the words land, its composer alone sends them', async () => {
  hostAnswers(true)
  await pressEnterThenShow([B, A], 'review this')
  expect(shownSends).toEqual([A])
  expect(sends).toEqual([])
})

/** Submit pressed on a card or message box while words are on their way, then `late` arrives. */
async function pressWhileSpeaking(options: {
  answer: boolean
  spokenHere: boolean
  leaveQuestion?: boolean
  late?: string
}): Promise<{ landed: string[]; presses: number }> {
  const root = { current: document.createElement('div') }
  const landed: string[] = []
  let presses = 0
  const unregister = registerDictationComposerTarget(
    root.current,
    (text) => landed.push(text) > 0,
    undefined,
    options.answer ? () => {} : undefined
  )
  const deliver = createDictationTranscriptDelivery()
  const kept: DictationKeptRecording = createDictationKeptRecording(
    options.spokenHere
      ? { kind: 'composer', ...getDictationComposerTarget(root.current)!, root: root.current }
      : null,
    deliver,
    {}
  )
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'speech', heardFinalText: true }
  }
  let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
  let press = (): void => {}
  function Card(): null {
    release = useDictationQueuedSend(sessionRef, { current: kept }).release
    press = useSendAfterDictation(root, () => void presses++)
    return null
  }
  const view = render(<Card />)
  if (options.spokenHere) {
    deliver('first', kept.target)
    await deliver.settled()
  }
  act(() => press())
  if (options.leaveQuestion) {
    retireDictationAnswer(root.current)
  }
  if (options.late) {
    deliver(options.late, kept.target)
  }
  await act(() => release(1, true))
  view.unmount()
  unregister()
  return { landed, presses }
}

it('drops a waiting press once its question was left, even though words had landed', async () => {
  const stayed = await pressWhileSpeaking({ answer: true, spokenHere: true })
  expect(stayed).toEqual({ landed: ['first'], presses: 1 })
  const left = await pressWhileSpeaking({ answer: true, spokenHere: true, leaveQuestion: true })
  expect(left).toEqual({ landed: ['first'], presses: 0 })
})

it('keeps words spoken for no field out of an answer, while a message box still takes them', async () => {
  const answer = await pressWhileSpeaking({ answer: true, spokenHere: false, late: 'stray' })
  expect(answer.landed).toEqual([])
  const box = await pressWhileSpeaking({ answer: false, spokenHere: false, late: 'stray' })
  expect(box).toEqual({ landed: ['stray'], presses: 1 })
})

it('refuses late words once the question was answered another way', async () => {
  const picked = await pressWhileSpeaking({
    answer: true,
    spokenHere: true,
    leaveQuestion: true,
    late: 'late'
  })
  expect(picked.landed).toEqual(['first'])
})
