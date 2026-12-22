import { afterEach, describe, expect, it } from 'vitest'
import { dirtyScopes, load, records, refusedScopes } from './native-chat-composer-draft-memory'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'
import { probeNativeChatCloseDraft } from './native-chat-close-draft-probe'

const SESSION = 'session-1'
const scope = structuredAgentSessionDraftScopeKey(SESSION)

function seed(text: string, scopeKey = scope): void {
  records.set(scopeKey, { text, images: [], savedAt: 1 })
}

afterEach(() => {
  records.clear()
  dirtyScopes.clear()
  refusedScopes.clear()
  load.hydrated = false
  load.gaveUp = false
})

describe('probeNativeChatCloseDraft', () => {
  it('cannot call a chat clean before the saved drafts have loaded', () => {
    load.hydrated = false
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('unavailable')
    // A load that exhausted its retries is hydrated for waiting writers, but it read nothing.
    load.hydrated = true
    load.gaveUp = true
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('unavailable')
  })

  it('reports clean only for a loaded store with no input for the chat', () => {
    load.hydrated = true
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('clean')
    seed('someone else wrote this', structuredAgentSessionDraftScopeKey('other-session'))
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('clean')
  })

  it('reports a draft that is typed, even one storage refused to save', () => {
    load.hydrated = true
    seed('unsent words')
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('draft')
    refusedScopes.add(scope)
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('unavailable')
  })

  it('finds a pane-scoped draft of one of the chat’s tabs', () => {
    load.hydrated = true
    seed('typed in the pane', 'tab-1:leaf-1')
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('draft')
    expect(probeNativeChatCloseDraft(SESSION, ['tab-9'])).toBe('clean')
  })

  it('treats a deleted pane draft whose write is still pending as unavailable', () => {
    load.hydrated = true
    dirtyScopes.add('tab-1:leaf-1')
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('unavailable')
  })

  it('treats an edit not yet written as unavailable', () => {
    load.hydrated = true
    dirtyScopes.add(scope)
    expect(probeNativeChatCloseDraft(SESSION, ['tab-1'])).toBe('unavailable')
  })
})
