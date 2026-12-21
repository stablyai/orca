import { getSchema } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import {
  BOT_MENTION_NODE,
  promptDocument
} from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import * as promptDoc from './mobile-bot-prompt-document.web'

const schema = getSchema(
  promptDoc.mobileBotPromptExtensions(promptDoc.createBotPillViews().nodeView)
)
const docOf = (text: string) => schema.nodeFromJSON(promptDocument(text))
const pills = (doc: ReturnType<typeof docOf>) => {
  let count = 0
  doc.descendants((node) => void (node.type.name === BOT_MENTION_NODE && count++))
  return count
}

const TOKENS = [
  '[Bot: Relay Scout](bot:b1)',
  '[Bot: Relay Scout](bot-chat:b1/c1)',
  '[Bot: Relay Scout](bot:b1@s1)',
  '[Bot: Relay Scout](bot:b1@client:i1)',
  '[Bot: R\\]e\\\\x](bot:b2)'
]
const DRAFT = `Ask ${TOKENS[0]} and ${TOKENS[1]} 👋🏽\n@Relay Scout stays text ${TOKENS[2]}${TOKENS[3]}\n\n${TOKENS[4]} [Bot: x](file:y)\n`

describe('mobile bot prompt document', () => {
  it('reads every token form back as the exact draft, and maps offsets/positions', () => {
    const doc = docOf(DRAFT)
    expect([promptDoc.promptText(doc), pills(doc)]).toEqual([DRAFT, TOKENS.length])
    expect(promptDoc.promptSliceText(doc.slice(0, doc.content.size))).toBe(DRAFT)
    const inside = (offset: number) =>
      TOKENS.some((token) => {
        for (let at = DRAFT.indexOf(token); at !== -1; at = DRAFT.indexOf(token, at + 1)) {
          if (offset > at && offset < at + token.length) {
            return true
          }
        }
        return false
      })
    for (let offset = 0; offset <= DRAFT.length; offset++) {
      const before = promptDoc.promptTextOffset(
        doc,
        promptDoc.promptTextPosition(doc, offset, 'before')
      )
      const after = promptDoc.promptTextOffset(
        doc,
        promptDoc.promptTextPosition(doc, offset, 'after')
      )
      if (inside(offset)) {
        expect(before).toBeLessThan(offset)
        expect(after).toBeGreaterThan(offset)
      } else {
        expect([before, after]).toEqual([offset, offset])
      }
    }
  })

  it('syncs to a parent draft with the fewest line changes and keeps the caret', () => {
    const typed = `first line\nAsk ${TOKENS[0].slice(0, -1)}`
    let state = EditorState.create({ schema, doc: docOf(typed) })
    expect(promptDoc.draftSyncTransaction(state, typed)).toBeNull()
    const closed = state.apply(
      state.tr.setSelection(TextSelection.atEnd(state.doc)).insertText(')')
    )
    const sync = promptDoc.draftSyncTransaction(closed, `first line\nAsk ${TOKENS[0]}`)
    expect(sync).not.toBeNull()
    state = closed.apply(sync!)
    expect([promptDoc.promptText(state.doc), pills(state.doc)]).toEqual([
      `first line\nAsk ${TOKENS[0]}`,
      1
    ])
    expect(state.doc.child(0)).toBe(closed.doc.child(0))
    expect(promptDoc.promptTextOffset(state.doc, state.selection.head)).toBe(
      promptDoc.promptText(state.doc).length
    )
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)))
    const next = `fi${TOKENS[1]} rst line\nAsk ${TOKENS[0]}`
    state = state.apply(promptDoc.draftSyncTransaction(state, next)!)
    expect([promptDoc.promptText(state.doc), pills(state.doc)]).toEqual([next, 2])
    expect(promptDoc.promptTextOffset(state.doc, state.selection.head)).toBe(1)
    expect(promptDoc.promptText(state.apply(promptDoc.draftSyncTransaction(state, '')!).doc)).toBe(
      ''
    )
  })
})
