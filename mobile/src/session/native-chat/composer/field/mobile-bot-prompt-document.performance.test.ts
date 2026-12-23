// @vitest-environment happy-dom
// Guards #76466 (revert of #76158) and PR #76474 perf audit contracts:
// - imageCount === 0 skips marker scanning and lineStarts indexing; empty markers skip lineStarts indexing
// - unchanged lines materialize 0 ProseMirror paragraph nodes; single-line edits materialize 1 paragraph
// - single-cursor line scanning is O(parts + markers)
// - pill registry mount/select/destroy is O(1) per pill with batched snapshots and isolated portal renders
// - dictation preview classifies full draft once across before+heard+after while preserving code fences
// - sentImagePromptMarkers collects offsets with 0 replacement string assembly
import { Editor, getSchema } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { act, createElement } from 'react'
import type * as ReactDomModule from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_MENTION_NODE } from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import type * as SentImagePromptMarkersModule from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'

type Tracker = {
  calls: number
  startReads: number
  wrapMarkers: boolean
  portalCalls: number
  actualSentImagePromptMarkers: null | typeof SentImagePromptMarkersModule.sentImagePromptMarkers
}

const tracker = vi.hoisted<Tracker>(() => ({
  calls: 0,
  startReads: 0,
  wrapMarkers: false,
  portalCalls: 0,
  actualSentImagePromptMarkers: null
}))

vi.mock('react-native', async () => ({
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  ...(await import('react-native-web')),
  Platform: { OS: 'web' },
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
vi.mock('lucide-react-native', () => ({
  Image: () => null
}))
const MOCK_COLORS = new Proxy({}, { get: () => '#111' })
vi.mock('../../../../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'light',
  useMobileColors: () => MOCK_COLORS
}))
vi.mock('./MobileNativeChatComposerAllocation', () => ({
  useMobileNativeChatComposerAllocation: () => null
}))
vi.mock('../../../../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => 0
}))
vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactDomModule>()
  return {
    ...actual,
    createPortal: (...args: Parameters<typeof actual.createPortal>) => {
      tracker.portalCalls += 1
      return actual.createPortal(...args)
    }
  }
})
vi.mock(
  '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers',
  async (importOriginal) => {
    const actual = await importOriginal<typeof SentImagePromptMarkersModule>()
    tracker.actualSentImagePromptMarkers = actual.sentImagePromptMarkers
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

import { DictationCopy } from './MobileNativeChatComposerDictationCopy.web'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField.web'
import * as promptDoc from './mobile-bot-prompt-document.web'
import { indexDraftLines } from './mobile-bot-prompt-lines'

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

const roots: Root[] = []
const mountRoot = () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, root }
}

describe('mobile bot prompt document scale contracts (#76466)', () => {
  afterEach(() => {
    while (roots.length > 0) {
      act(() => roots.pop()?.unmount())
    }
    document.body.replaceChildren()
    vi.restoreAllMocks()
    tracker.calls = 0
    tracker.startReads = 0
    tracker.wrapMarkers = false
    tracker.portalCalls = 0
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

  it.each([20, 200])(
    'mounts, selects, and destroys %i mixed image and bot pill views in O(1) with batched snapshots',
    async (count) => {
      const registry = promptDoc.createBotPillViews()
      let notifications = 0
      let staleNotifications = 0
      const unsubActive = registry.subscribe(() => {
        notifications += 1
      })
      const unsubStale = registry.subscribe(() => {
        staleNotifications += 1
      })
      unsubStale()

      const imageNode = schema.nodes[promptDoc.IMAGE_REFERENCE_NODE].create({ number: 1 })
      const botNode = schema.nodes[BOT_MENTION_NODE].create({
        id: 'b1',
        name: 'Scout',
        chatId: '',
        server: '',
        client: ''
      })
      const filterSpy = vi.spyOn(Array.prototype, 'filter')
      const mapSpy = vi.spyOn(Array.prototype, 'map')

      const views: ReturnType<typeof registry.nodeView>[] = []
      for (let i = 0; i < count; i++) {
        const node = i % 2 === 0 ? imageNode : botNode
        views.push(registry.nodeView({ node }))
      }
      expect(notifications).toBe(0)
      expect(filterSpy).toHaveBeenCalledTimes(0)
      expect(mapSpy).toHaveBeenCalledTimes(0)

      const mounted = registry.read()
      expect(mounted).toHaveLength(count)
      expect(registry.read()).toBe(mounted)
      await Promise.resolve()
      expect(notifications).toBe(1)
      expect(staleNotifications).toBe(0)

      views[0].selectNode()
      views[0].selectNode()
      const selected = registry.read()
      expect(selected[0].selected).toBe(true)
      for (let i = 1; i < count; i++) {
        expect(selected[i]).toBe(mounted[i])
      }
      await Promise.resolve()
      expect(notifications).toBe(2)

      views[0].deselectNode()
      await Promise.resolve()
      expect(notifications).toBe(3)
      expect(registry.read()[0].selected).toBe(false)

      for (const view of views) {
        view.destroy()
      }
      expect(filterSpy).toHaveBeenCalledTimes(0)
      expect(mapSpy).toHaveBeenCalledTimes(0)
      expect(registry.read()).toHaveLength(0)
      await Promise.resolve()
      expect(notifications).toBe(4)

      unsubActive()
      const afterUnsub = registry.nodeView({ node: imageNode })
      afterUnsub.destroy()
      await Promise.resolve()
      expect(notifications).toBe(4)
      expect(registry.read()).toHaveLength(0)
    }
  )

  it.each([20, 200])(
    'publishes %i pasted and deleted pills synchronously once per EditorView transaction',
    (count) => {
      const pills = promptDoc.createBotPillViews()
      let notifications = 0
      const unsubscribe = pills.subscribe(() => {
        notifications += 1
      })
      const host = document.createElement('div')
      const editor = new Editor({
        element: host,
        extensions: promptDoc.mobileBotPromptExtensions(pills.nodeView, pills.flush),
        content: promptDoc.mobilePromptDocument('', 1)
      })
      const { view } = editor
      notifications = 0

      const pasted = `${BOT} [Image #1] `.repeat(count / 2)
      view.dispatch(
        view.state.tr.replaceSelection(promptDoc.promptSlice(view.state.schema, pasted, 1))
      )
      const afterPaste = pills.read()
      expect(afterPaste).toHaveLength(count)
      expect(notifications).toBe(1)

      let imagePos = -1
      view.state.doc.descendants((node, pos) => {
        if (imagePos === -1 && node.type.name === promptDoc.IMAGE_REFERENCE_NODE) {
          imagePos = pos
        }
      })
      expect(imagePos).toBeGreaterThan(-1)
      editor.commands.setNodeSelection(imagePos)
      const afterSelect = pills.read()
      expect(afterSelect.filter((pill) => pill.selected)).toHaveLength(1)
      expect(notifications).toBe(2)

      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, 1, view.state.doc.content.size - 1))
          .deleteSelection()
      )
      expect(pills.read()).toHaveLength(0)
      expect(notifications).toBe(3)

      editor.destroy()
      pills.flush()
      unsubscribe()
      expect(pills.read()).toHaveLength(0)
    }
  )

  it('isolates unchanged pill portals from unrelated typing renders', () => {
    const { host, root } = mountRoot()
    const pillLine = '[Image #1] '.repeat(20)
    const render = (value: string) =>
      act(() =>
        root.render(
          createElement(MobileNativeChatComposerField, {
            value,
            imageCount: 1,
            skillToken: null,
            draftScopeKey: 'scope-a'
          })
        )
      )
    render(`${pillLine}\nhello`)
    expect(host.querySelectorAll('[data-mobile-image-reference="1"] [role="img"]')).toHaveLength(20)

    tracker.portalCalls = 0
    render(`${pillLine}\nhelloa`)
    render(`${pillLine}\nhelloab`)
    render(`${pillLine}\nhelloabc`)
    expect(tracker.portalCalls).toBe(0)

    render(`${pillLine}\nhelloabc [Image #1]`)
    expect(host.querySelectorAll('[data-mobile-image-reference="1"] [role="img"]')).toHaveLength(21)
  })

  it.each([20, 200])(
    'scans the full draft once per dictation preview render (%i markers) while preserving fences',
    (count) => {
      const { host, root } = mountRoot()
      const repeated = '[Image #1] '.repeat(count)

      tracker.calls = 0
      act(() =>
        root.render(
          createElement(DictationCopy, {
            preview: { before: repeated, text: 'spoken', after: '' },
            skillToken: null,
            bots: undefined,
            imageCount: 1,
            maxHeight: 200
          })
        )
      )
      expect(tracker.calls).toBe(1)
      expect(host.querySelectorAll('[role="img"]')).toHaveLength(count)

      tracker.calls = 0
      act(() =>
        root.render(
          createElement(DictationCopy, {
            preview: {
              before: `\`\`\`\n${repeated}`,
              text: 'spoken',
              after: ' [Image #1]\n```\n[Image #1]'
            },
            skillToken: null,
            bots: undefined,
            imageCount: 1,
            maxHeight: 200
          })
        )
      )
      expect(tracker.calls).toBe(1)
      expect(host.querySelectorAll('[role="img"]')).toHaveLength(1)

      tracker.calls = 0
      act(() =>
        root.render(
          createElement(DictationCopy, {
            preview: { before: repeated, text: 'spoken', after: repeated },
            skillToken: null,
            bots: undefined,
            imageCount: 0,
            maxHeight: 200
          })
        )
      )
      expect(tracker.calls).toBe(0)
      expect(host.querySelectorAll('[role="img"]')).toHaveLength(0)
    }
  )

  it.each([20, 200])(
    'collects %i sentImagePromptMarkers offsets with 0 replacement string joins or slices',
    (count) => {
      const collect = tracker.actualSentImagePromptMarkers!
      const plain = Array.from({ length: count }, (_, i) => `item ${i} [Image #1]`).join('\n')
      const joinSpy = vi.spyOn(Array.prototype, 'join')
      const sliceSpy = vi.spyOn(String.prototype, 'slice')

      const plainFound = collect(plain)
      const plainJoins = joinSpy.mock.calls.length
      const plainSlices = sliceSpy.mock.calls.length
      expect(plainFound).toHaveLength(count)
      expect(plainJoins).toBe(0)
      expect(plainSlices).toBe(0)

      const fenced = `\`\`\`\n[Image #1]\n\`\`\`\n${plain}\n\`[Image #1]\``
      joinSpy.mockClear()
      const fencedFound = collect(fenced)
      const fencedJoins = joinSpy.mock.calls.length
      expect(fencedFound).toHaveLength(count)
      expect(fencedJoins).toBe(0)
    }
  )

  it.each([20, 200])(
    'skips lineStarts indexing and pushes 0 offsets when markers are empty (%i lines)',
    (lineCount) => {
      const markerDraft = Array.from({ length: lineCount }, (_, i) => `Line ${i} [Image #1]`).join(
        '\n'
      )
      const plainTextDraft = Array.from({ length: lineCount }, (_, i) => `Line ${i} plain`).join(
        '\n'
      )
      const outOfRangeDraft = Array.from(
        { length: lineCount },
        (_, i) => `Line ${i} [Image #9]`
      ).join('\n')
      const pushSpy = vi.spyOn(Array.prototype, 'push')

      const zeroPhotos = indexDraftLines(markerDraft, 0)
      const zeroPhotoPushes = pushSpy.mock.calls.length
      expect(zeroPhotos.markers).toHaveLength(0)
      expect(zeroPhotos.lineStarts).toBeNull()
      expect(zeroPhotos.markerEnds).toBeNull()
      expect(zeroPhotoPushes).toBe(0)

      pushSpy.mockClear()
      const plainWithPhotos = indexDraftLines(plainTextDraft, 2)
      const plainPushes = pushSpy.mock.calls.length
      expect(plainWithPhotos.markers).toHaveLength(0)
      expect(plainWithPhotos.lineStarts).toBeNull()
      expect(plainWithPhotos.markerEnds).toBeNull()
      expect(plainPushes).toBe(0)

      pushSpy.mockClear()
      const outOfRange = indexDraftLines(outOfRangeDraft, 2)
      const outOfRangePushes = pushSpy.mock.calls.length
      expect(outOfRange.markers).toHaveLength(0)
      expect(outOfRange.lineStarts).toBeNull()
      expect(outOfRange.markerEnds).toBeNull()
      // Only sentImagePromptMarkers pushes raw [Image #9] candidates; 0 lineStarts/markerEnds pushes.
      expect(outOfRangePushes).toBe(lineCount)
    }
  )
})
