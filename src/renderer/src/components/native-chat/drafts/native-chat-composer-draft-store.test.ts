import { describe, expect, it } from 'vitest'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'

describe('clearNativeChatComposerDraftIfUnchanged', () => {
  it('keeps images a host command never sent, and leaves a draft edited since', () => {
    const scope = structuredAgentSessionDraftScopeKey('restart-session')
    const images = [{ id: 'i1', path: '/tmp/shot.png' }]
    updateNativeChatComposerDraft(scope, { text: '/restart', images }, 'immediate')
    const submitted = readNativeChatComposerDraft(scope)

    updateNativeChatComposerDraft(scope, { text: '/restart now' }, 'immediate')
    expect(clearNativeChatComposerDraftIfUnchanged(scope, submitted, { keepImages: true })).toBe(
      false
    )
    expect(readNativeChatComposerDraft(scope).text).toBe('/restart now')

    updateNativeChatComposerDraft(scope, { text: '/restart' }, 'immediate')
    expect(clearNativeChatComposerDraftIfUnchanged(scope, submitted, { keepImages: true })).toBe(
      true
    )
    expect(readNativeChatComposerDraft(scope)).toMatchObject({ text: '', images })
  })
})
