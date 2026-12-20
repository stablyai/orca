import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import {
  captureMobileNativeChatTextDestination,
  focusMobileNativeChatTextDestination,
  pruneMobileNativeChatTabInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  closeMobileNativeChatTabDraft,
  readMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'
import { useMobileNativeChatComposerDictation } from './use-mobile-native-chat-composer-dictation'

const placeCaret = (): void => {}

function Field({
  scope,
  insertDictation
}: {
  scope: string
  insertDictation?: (insert: (draft: string) => string) => boolean | void
}): null {
  useMobileNativeChatComposerDictation({
    draftScopeKey: scope,
    value: '',
    insertDictation,
    placeCaret
  })
  return null
}

function mount(scope: string, insertDictation?: (insert: (draft: string) => string) => boolean) {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(createElement(Field, { scope, insertDictation }))
  })
  focusMobileNativeChatTextDestination(scope)
  return { tree, destination: captureMobileNativeChatTextDestination()! }
}

it('keeps no draft destination for a field that writes its own dictation', () => {
  let answer = ''
  const scopes = Array.from({ length: 3 }, (_, question) => `host\0worktree\0ask:${question}`)
  const fields = scopes.map((scope) =>
    mount(scope, (insert) => {
      answer = insert(answer)
      return true
    })
  )
  act(() => fields.forEach(({ tree }) => tree.unmount()))

  // A dictation that finishes after its field left the screen still lands through the field's writer.
  expect(fields[0]!.destination.insert('late words')).toBe(true)
  expect(answer).toBe('late words')
  // A tab update scans every held destination under its workspace: none was held for these fields.
  expect(pruneMobileNativeChatTabInputs('host', 'worktree', [])).toEqual([])
})

it('still refuses a late dictation into a retired chat draft', () => {
  const scope = 'host\0worktree\0tab'
  const { tree, destination } = mount(scope)
  expect(destination.insert('heard')).not.toBe(false)
  expect(readMobileNativeChatDraftText(scope)).toBe('heard')

  closeMobileNativeChatTabDraft(scope)
  expect(destination.insert('late words')).toBe(false)
  expect(readMobileNativeChatDraftText(scope)).toBe('')
  act(() => tree.unmount())
})
