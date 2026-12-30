import { afterEach, beforeEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import {
  cliChatResumeWords,
  moveCliChatResumeDraft,
  returnCliChatResumeDraft
} from './cli-chat-resume-unsent'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'

const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const source: Parameters<typeof cliChatResumeWords>[0] = {
  paneKey: PANE,
  workspaceId: 'workspace-1',
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  agent: 'claude',
  providerSessionId: 'conversation'
}

let storage: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>
const stored = () => storage.drafts.get(PANE)?.text

beforeEach(() => {
  clearNativeChatComposerDraftsForTests()
  storage = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(storage)
})
afterEach(() => clearNativeChatComposerDraftsForTests())

// A stop can empty the agent's line; the saved copy was then replaced by nothing.
it('keeps saved words when the line is read empty, and gives them back when the terminal stays', async () => {
  const words = cliChatResumeWords(source)
  expect(await words.keep('half a thought')).toBe(true)
  expect(stored()).toBe('half a thought')
  expect(await words.keep('')).toBe(true)
  expect(stored()).toBe('half a thought')
  words.stay('')
  expect(readNativeChatDraftCache(PANE)).toBe('half a thought')
})

it('takes the recalled queue in place of the part it saved, and loses neither text to another', async () => {
  const words = cliChatResumeWords(source)
  await words.keep('half')
  await words.keep('queued one\nhalf')
  expect(stored()).toBe('queued one\nhalf')
  await words.keep('typed anew')
  expect(stored()).toBe('queued one\nhalf\n\ntyped anew')
})

it('leaves no second copy of words the terminal still shows', async () => {
  writeNativeChatDraftCache(PANE, 'from the chat view')
  const words = cliChatResumeWords(source)
  await words.keep('half')
  expect(readNativeChatDraftCache(PANE)).toBe('from the chat view\n\nhalf')
  words.stay('half')
  expect(readNativeChatDraftCache(PANE)).toBe('from the chat view')
})

// The host can refuse a close after the draft moved: the next try then saved the words twice.
it('moves later typing once when the host kept the terminal in between', async () => {
  const words = cliChatResumeWords(source)
  await words.keep('half')
  moveCliChatResumeDraft(source, 'chat')
  returnCliChatResumeDraft(source, 'chat')
  await words.keep('half and more')
  moveCliChatResumeDraft(source, 'chat')
  const chat = structuredAgentSessionDraftScopeKey('chat')
  expect(readNativeChatDraftCache(chat)).toBe('half and more')
  expect(readNativeChatDraftCache(PANE)).toBe('')
})

it('reports words that storage refused', async () => {
  storage.refuseWrites = true
  expect(await cliChatResumeWords(source).keep('half')).toBe(false)
})

it('keeps saved words when stay has no proven live terminal line', async () => {
  const words = cliChatResumeWords(source)
  expect(await words.keep('keep lost reply')).toBe(true)
  words.stay()
  expect(readNativeChatDraftCache(PANE)).toBe('keep lost reply')
})
