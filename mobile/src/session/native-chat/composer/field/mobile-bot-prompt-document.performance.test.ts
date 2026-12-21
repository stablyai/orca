// Guards #76466 (revert of #76158): syncing unchanged mobile composer drafts must skip
// image marker scanning when imageCount === 0, materialize zero ProseMirror paragraph nodes
// on matching lines, materialize only the edited line on a single-line change, and scan
// markers linearly in O(parts + markers) rather than O(parts * markers).
import { getSchema } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as SentImagePromptMarkersModule from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'

const tracker = vi.hoisted(() => ({
  calls: 0,
  startReads: 0,
  wrapMarkers: false
}))

vi.mock(
  '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers',
  async (importOriginal) => {
    const actual = await importOriginal<typeof SentImagePromptMarkersModule>()
    return {
      ...actual,
      sentImagePromptMarkers: (text: string) => {
        tracker.calls += 1
        const found = actual.sentImagePromptMarkers(text)
        if (!tracker.wrapMarkers) {
          return found
        }
        return found.map((marker) => {
          const { number, start, end } = marker
          return {
            number,
            get start() {
              tracker.startReads += 1
              return start
            },
            end
          }
        })
      }
    }
  }
)

import * as promptDoc from './mobile-bot-prompt-document.web'

const schema = getSchema(
  promptDoc.mobileBotPromptExtensions(promptDoc.createBotPillViews().nodeView)
)

const BOT = '[Bot: Scout](bot:b1)'

const multiLineDraft = (lines: number): string =>
  Array.from({ length: lines }, (_, i) => `Line ${i} ${BOT} [Image #1] and ${BOT} [Image #1]`).join(
    '\n'
  )

const singleLineAlternating = (pairs: number): string =>
  Array.from({ length: pairs }, () => `${BOT} [Image #1]`).join(' ')

describe('mobile bot prompt document scale contracts (#76466)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    tracker.calls = 0
    tracker.startReads = 0
    tracker.wrapMarkers = false
  })

  it.each([20, 200])(
    'skips image marker scans and paragraph allocations at imageCount === 0 (%i lines)',
    (lineCount) => {
      const draft = multiLineDraft(lineCount)
      const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 0))
      const state = EditorState.create({ schema, doc })
      tracker.calls = 0
      tracker.startReads = 0
      const nodeFromJson = vi.spyOn(schema, 'nodeFromJSON')

      expect(promptDoc.draftSyncTransaction(state, draft, 0)).toBeNull()
      expect(tracker.calls).toBe(0)
      expect(nodeFromJson).toHaveBeenCalledTimes(0)
    }
  )

  it.each([
    [20, 120],
    [200, 1200]
  ])(
    'echoes %i matching lines with attached photos using 0 nodeFromJSON calls and linear marker reads',
    (lineCount, expectedStartReads) => {
      const draft = multiLineDraft(lineCount)
      const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 2))
      const state = EditorState.create({ schema, doc })
      tracker.calls = 0
      tracker.startReads = 0
      tracker.wrapMarkers = true
      const nodeFromJson = vi.spyOn(schema, 'nodeFromJSON')

      expect(promptDoc.draftSyncTransaction(state, draft, 2)).toBeNull()
      expect(nodeFromJson).toHaveBeenCalledTimes(0)
      expect(tracker.calls).toBe(1)
      expect(tracker.startReads).toBe(expectedStartReads)
    }
  )

  it.each([
    [20, 59],
    [200, 599]
  ])(
    'scans a single line with %i alternating bot mentions and [Image #1] markers in O(parts + markers)',
    (pairs, expectedStartReads) => {
      const draft = singleLineAlternating(pairs)
      const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(draft, 1))
      const state = EditorState.create({ schema, doc })
      tracker.calls = 0
      tracker.startReads = 0
      tracker.wrapMarkers = true
      const nodeFromJson = vi.spyOn(schema, 'nodeFromJSON')

      expect(promptDoc.draftSyncTransaction(state, draft, 1)).toBeNull()
      expect(nodeFromJson).toHaveBeenCalledTimes(0)
      expect(tracker.calls).toBe(1)
      expect(tracker.startReads).toBe(expectedStartReads)
    }
  )

  it('materializes at most 1 paragraph node for a single-line edit in a 200-line draft', () => {
    const lines = Array.from(
      { length: 200 },
      (_, i) => `Line ${i} ${BOT} [Image #1] and ${BOT} [Image #1]`
    )
    const initial = lines.join('\n')
    const doc = schema.nodeFromJSON(promptDoc.mobilePromptDocument(initial, 2))
    const state = EditorState.create({ schema, doc })
    lines[100] = `Edited line 100 ${BOT} [Image #2]`
    const updated = lines.join('\n')
    const nodeFromJson = vi.spyOn(schema, 'nodeFromJSON')

    const tr = promptDoc.draftSyncTransaction(state, updated, 2)
    expect(tr).not.toBeNull()
    const materializedParagraphs = nodeFromJson.mock.calls.filter(
      ([json]) =>
        typeof json === 'object' && json !== null && 'type' in json && json.type === 'paragraph'
    )
    expect(materializedParagraphs).toHaveLength(1)
    expect(nodeFromJson).toHaveBeenCalledTimes(5)
    const next = state.apply(tr!)
    expect(promptDoc.promptText(next.doc)).toBe(updated)
    expect(next.doc.child(0)).toBe(state.doc.child(0))
    expect(next.doc.child(199)).toBe(state.doc.child(199))
  })
})
