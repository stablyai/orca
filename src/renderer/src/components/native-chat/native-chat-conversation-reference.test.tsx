// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { addConversationReferenceToComposer } from './conversation-reference-insertion'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './drafts/native-chat-draft-reset'
import {
  conversationReferenceUri,
  type ConversationReference
} from '../../../../shared/conversation-reference'

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  vi.unstubAllGlobals()
})

it('keeps a delayed reference in its original draft after the destination changes', async () => {
  let scope = 'agent-session:target'
  const deferred = Promise.withResolvers<ConversationReference>()
  vi.stubGlobal('api', { aiVault: { createConversationReference: () => deferred.promise } })
  const pending = addConversationReferenceToComposer(
    {
      scope: () => scope,
      input: { current: null },
      element: () => null,
      environmentId: () => undefined,
      disabled: () => false,
      composing: () => false
    },
    {
      source: { kind: 'transcript', agent: 'claude', sessionId: 'source' },
      title: 'Earlier work',
      executionHostId: 'local'
    }
  )
  updateNativeChatComposerDraft(scope, { text: 'Keep this draft' }, 'immediate')
  scope = 'agent-session:other'
  const uri = conversationReferenceUri('12345678-1234-4234-8234-123456789abc')
  deferred.resolve({ uri, title: 'Earlier work', agent: 'claude' })
  await pending
  const draft = readNativeChatComposerDraft('agent-session:target')
  expect(draft.text).toContain('Keep this draft')
  expect(draft.text).toContain(`[Earlier work](${uri})`)
  expect(readNativeChatComposerDraft(scope).text).toBe('')
})
