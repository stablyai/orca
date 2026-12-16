import { getSchema } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import {
  BOT_MENTION_NODE,
  promptDocument
} from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import {
  createBotPillViews,
  draftSyncTransaction,
  mobileBotPromptExtensions,
  promptSliceText,
  promptText,
  promptTextOffset,
  promptTextPosition
} from './mobile-bot-prompt-document.web'

const schema = getSchema(mobileBotPromptExtensions(createBotPillViews().nodeView))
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
  it('reads every token form back as the exact draft, and nothing else as a pill', () => {
    const doc = docOf(DRAFT)
    expect(promptText(doc)).toBe(DRAFT)
    expect(pills(doc)).toBe(TOKENS.length)
    expect(promptSliceText(doc.slice(0, doc.content.size))).toBe(DRAFT)
  })

  it('maps each text offset to a position and back, a pill counting as its whole token', () => {
    const doc = docOf(DRAFT)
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
      const before = promptTextOffset(doc, promptTextPosition(doc, offset, 'before'))
      const after = promptTextOffset(doc, promptTextPosition(doc, offset, 'after'))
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
    let state = EditorState.create({ schema, doc: docOf(`${typed}`) })
    expect(draftSyncTransaction(state, typed)).toBeNull()
    // Typing a token's last character by hand makes it a pill, caret after it.
    const closed = state.apply(
      state.tr.setSelection(TextSelection.atEnd(state.doc)).insertText(')')
    )
    const sync = draftSyncTransaction(closed, `first line\nAsk ${TOKENS[0]}`)
    expect(sync).not.toBeNull()
    state = closed.apply(sync!)
    expect(promptText(state.doc)).toBe(`first line\nAsk ${TOKENS[0]}`)
    expect(pills(state.doc)).toBe(1)
    expect(state.doc.child(0)).toBe(closed.doc.child(0))
    expect(promptTextOffset(state.doc, state.selection.head)).toBe(promptText(state.doc).length)
    // A parent edit elsewhere (a clear, a pick) lands exactly; a caret before it stays put.
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)))
    const next = `fi${TOKENS[1]} rst line\nAsk ${TOKENS[0]}`
    state = state.apply(draftSyncTransaction(state, next)!)
    expect(promptText(state.doc)).toBe(next)
    expect(pills(state.doc)).toBe(2)
    expect(promptTextOffset(state.doc, state.selection.head)).toBe(1)
    expect(promptText(state.apply(draftSyncTransaction(state, '')!).doc)).toBe('')
  })
})
