// @vitest-environment happy-dom
import { getSchema } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import { describe, expect, it } from 'vitest'
import { nativeChatPromptPillKey } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-pill-keys'
import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import {
  BOT_MENTION_NODE,
  promptDocument
} from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import * as promptDoc from './mobile-bot-prompt-document.web'

const schema = getSchema(
  promptDoc.mobileBotPromptExtensions(promptDoc.createBotPillViews().nodeView)
)
const docOf = (text: string) => schema.nodeFromJSON(promptDocument(text))
const pills = (doc: ReturnType<typeof docOf>, type = BOT_MENTION_NODE) => {
  let count = 0
  doc.descendants((node) => void (node.type.name === type && count++))
  return count
}
const images = (doc: ReturnType<typeof docOf>) => {
  const numbers: unknown[] = []
  doc.descendants(
    (node) =>
      void (node.type.name === promptDoc.IMAGE_REFERENCE_NODE && numbers.push(node.attrs.number))
  )
  return numbers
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

  it('shows only the [Image #N] of attached photos as pills, and reads them back as the draft', () => {
    const draft = `${TOKENS[0]}[Image #1] see [Image #2]\n[Image #3] [Image #0] [Image #01]`
    const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 2))
    expect([images(doc), pills(doc)]).toEqual([[1, 2], 1])
    expect(promptDoc.promptText(doc)).toBe(draft)
    expect(promptDoc.promptSliceText(doc.slice(0, doc.content.size))).toBe(draft)
    const pasted = promptDoc.promptSlice(schema, draft, 2)
    expect(promptDoc.promptSliceText(pasted)).toBe(draft)
    expect(images(schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft)))).toEqual([])
    const markerEnd = draft.indexOf(' see')
    expect(promptDoc.promptTextOffset(doc, promptDoc.promptTextPosition(doc, markerEnd - 3))).toBe(
      TOKENS[0].length
    )
  })

  it('keeps [Image #N] inside inline code and fences as plain text', () => {
    const draft = 'a `[Image #1]` b [Image #1]\n```\n[Image #2]\n```\n[Image #2]'
    const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 2))
    expect([images(doc), promptDoc.promptText(doc)]).toEqual([[1, 2], draft])
    const state = EditorState.create({ schema, doc })
    expect(promptDoc.draftSyncTransaction(state, draft, 2)).toBeNull()
    const unfenced = draft.replaceAll('```', 'x')
    const synced = state.apply(promptDoc.draftSyncTransaction(state, unfenced, 2)!)
    expect(images(synced.doc)).toEqual([1, 2, 2])
  })

  it('resyncs a line whose pill moves when a backtick on another line toggles', () => {
    const typed = '`a\n[Image #1] ` [Image #1] `'
    const state = EditorState.create({
      schema,
      doc: schema.nodeFromJSON(promptDoc.mobilePromptDocument(typed, 1))
    })
    expect(state.doc.child(1).child(1).type.name).toBe(promptDoc.IMAGE_REFERENCE_NODE)
    const untoggled = typed.slice(1)
    const synced = state.apply(promptDoc.draftSyncTransaction(state, untoggled, 1)!)
    expect(promptDoc.promptText(synced.doc)).toBe(untoggled)
    expect(synced.doc.child(1).firstChild?.type.name).toBe(promptDoc.IMAGE_REFERENCE_NODE)
  })

  it('judges markers around a dictation split against the whole draft', () => {
    const [before, heard, after] = ['```\n[Image #1] ', 'spoken', ' [Image #2]\n```\n[Image #1]']
    const full = before + heard + after
    const doc = (from: number, to: number) =>
      schema.nodeFromJSON({
        type: 'doc',
        content: promptDoc
          .promptLinesIn(full, 2, from, to)
          .map((content) => ({ type: 'paragraph', content }))
      })
    expect(images(doc(0, before.length))).toEqual([])
    const afterDoc = doc(before.length + heard.length, full.length)
    expect([images(afterDoc), promptDoc.promptText(afterDoc)]).toEqual([[1], after])
  })

  it('deletes an image pill whole and follows a thumbnail removal that renumbers', () => {
    const draft = 'look [Image #1] and [Image #2]'
    const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 2))
    const view = new EditorView(document.createElement('div'), {
      state: EditorState.create({ schema, doc, selection: TextSelection.atEnd(doc) })
    })
    expect(nativeChatPromptPillKey(view, 'Backspace')).toBe(true)
    expect([promptDoc.promptText(view.state.doc), images(view.state.doc)]).toEqual([
      'look [Image #1] and ',
      [1]
    ])
    view.destroy()

    let state = EditorState.create({
      schema,
      doc: schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 2))
    })
    const kept = queuedEditTextForKeptImages(draft, ['a', 'b'], ['b'])
    state = state.apply(promptDoc.draftSyncTransaction(state, kept, 1)!)
    expect([promptDoc.promptText(state.doc), images(state.doc)]).toEqual([kept, [1]])
    expect(promptDoc.draftSyncTransaction(state, kept, 1)).toBeNull()
    const none = queuedEditTextForKeptImages(kept, ['b'], [])
    state = state.apply(promptDoc.draftSyncTransaction(state, none, 0)!)
    expect([promptDoc.promptText(state.doc), images(state.doc)]).toEqual([none, []])
  })

  it('resyncs when pasting a prefix that widens an existing bot mention token boundary', () => {
    const initial = '[Bot: Scout](bot:b1)'
    const state = EditorState.create({
      schema,
      doc: schema.nodeFromJSON(promptDoc.mobilePromptDocument(initial, 0))
    })
    const pasted = state.apply(state.tr.insertText('[Bot: Test\\', 1))
    expect(pasted.doc.child(0).childCount).toBe(2)
    const nextText = promptDoc.promptText(pasted.doc)
    expect(nextText).toBe('[Bot: Test\\[Bot: Scout](bot:b1)')
    const sync = promptDoc.draftSyncTransaction(pasted, nextText, 0)
    expect(sync).not.toBeNull()
    const synced = pasted.apply(sync!)
    expect([promptDoc.promptText(synced.doc), pills(synced.doc)]).toEqual([nextText, 1])
    expect(synced.doc.child(0).childCount).toBe(1)
    expect(synced.doc.child(0).firstChild?.attrs.name).toBe('Test[Bot: Scout')
    expect(promptDoc.draftSyncTransaction(synced, nextText, 0)).toBeNull()
  })
})
