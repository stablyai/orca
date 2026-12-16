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

  it('clears the stored document when keeping images after /restart', () => {
    const scope = structuredAgentSessionDraftScopeKey('restart-document-session')
    const images = [{ id: 'i2', path: '/tmp/shot.png' }]
    const document = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '/restart' }] }]
    }
    updateNativeChatComposerDraft(scope, { text: '/restart', document, images }, 'immediate')
    const submitted = readNativeChatComposerDraft(scope)

    expect(clearNativeChatComposerDraftIfUnchanged(scope, submitted, { keepImages: true })).toBe(
      true
    )
    const cleared = readNativeChatComposerDraft(scope)
    expect(cleared).toMatchObject({ text: '', images })
    expect(cleared.document).toBeUndefined()
  })

  it('keeps a document changed since /restart was sent even when text and images match', () => {
    const scope = structuredAgentSessionDraftScopeKey('restart-document-changed-session')
    const images = [{ id: 'i3', path: '/tmp/shot.png' }]
    const sentDocument = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '/restart' }] }]
    }
    updateNativeChatComposerDraft(
      scope,
      { text: '/restart', document: sentDocument, images },
      'immediate'
    )
    const submitted = readNativeChatComposerDraft(scope)
    const repicked = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'skillChip', attrs: { name: 'restart' } }]
        }
      ]
    }
    updateNativeChatComposerDraft(scope, { document: repicked }, 'immediate')

    expect(clearNativeChatComposerDraftIfUnchanged(scope, submitted, { keepImages: true })).toBe(
      false
    )
    expect(readNativeChatComposerDraft(scope)).toMatchObject({
      text: '/restart',
      images,
      document: repicked
    })
  })
})
