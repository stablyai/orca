// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as bridge from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import {
  EDITOR_METHODS,
  FRAME_EVENTS
} from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { createPanelMessageBudget } from '../../../../../shared/plugins/frames/plugin-panel-message-budget'
import { PLUGIN_FRAME_DOCUMENT_SCRIPT } from '../../../../../shared/plugins/frames/plugin-panel-shell-document'
import {
  PLUGIN_PROTOCOL_VERSION,
  pluginEvent,
  readPluginEnvelope
} from '../../../../../shared/plugins/frames/plugin-protocol'
import { useAppStore } from '@/store/index'
import type { ActivePluginCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type * as HiddenChars from '../../../../../shared/text/prompt-hidden-characters'
import type * as PluginFrameElementModule from '../../plugins/frames/plugin-frame-element'
import type { CustomEditorHostOptions } from './plugin-custom-editor-host-types'
import { createCustomEditorHost } from './plugin-custom-editor-host'
import { formatCustomEditorPrompt, shouldClearSubmittedDraft } from './custom-editor-prompt'
import PluginCustomEditorFrame from './PluginCustomEditorFrame'

type Sel = bridge.CustomEditorSelection
type MockEntry =
  | { status: 'loading' }
  | { status: 'ready'; html: string; revision: number; sessionToken: string }

const READY: MockEntry = {
  status: 'ready',
  html: '<html></html>',
  revision: 1,
  sessionToken: 's'.repeat(32)
}
const INITIAL_OPEN_FILES = useAppStore.getState().openFiles
let mockEntry: MockEntry = READY
let onFramePost: ((message: unknown) => void) | null = null
const probe: { scanned: string[] | null; prompt: string | null } = { scanned: null, prompt: null }
const wrapped = new WeakSet<object>()

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_k: string, fb?: string) => fb ?? _k
}))
vi.mock('./plugin-editor-capture-status', () => ({
  usePluginEditorCaptureView: () => ({ captureLoad: 0, captureSize: null }),
  usePluginEditorCaptureReport: () => () => {}
}))
vi.mock('../../plugins/frames/use-plugin-panel-theme-revision', () => ({
  usePluginFrameThemeSync: () => {}
}))
vi.mock('../../plugins/frames/use-plugin-frame-entry', () => ({
  usePluginFrameEntry: () => ({ entry: mockEntry, markUnresponsive: vi.fn(), remountGone: vi.fn() })
}))
vi.mock('../../../../../shared/text/prompt-hidden-characters', async (orig) => {
  const m = await orig<typeof HiddenChars>()
  const fn = m.stripHiddenPromptCharacters
  return { ...m, stripHiddenPromptCharacters: (s: string) => (probe.scanned?.push(s), fn(s)) }
})
vi.mock('@/components/editor/review-note-delivery/ReviewNotesSendMenuContent', () => ({
  ReviewNotesSendMenuContent: ({ prompt }: { prompt: string }) => ((probe.prompt = prompt), null)
}))
vi.mock('../../plugins/frames/plugin-frame-element', async (importOriginal) => {
  const actual = await importOriginal<typeof PluginFrameElementModule>()
  return {
    ...actual,
    pluginFrameWindowOf: (el: Parameters<typeof actual.pluginFrameWindowOf>[0]) => {
      const win = actual.pluginFrameWindowOf(el)
      if (win && !wrapped.has(win)) {
        wrapped.add(win)
        const orig = win.postMessage.bind(win)
        win.postMessage = (m: unknown, o: string, t?: Transferable[]) => {
          onFramePost?.(m)
          orig(m, o, t)
        }
      }
      return win
    }
  }
})

afterEach(() => {
  cleanup()
  onFramePost = probe.scanned = probe.prompt = null
  mockEntry = READY
  useAppStore.setState({ openFiles: INITIAL_OPEN_FILES })
  vi.useRealTimers()
})

const p = (id: string, label = id, details?: string): Sel =>
  details !== undefined ? { id, label, details } : { id, label }
const selEvt = (payload: unknown) => pluginEvent(FRAME_EVENTS.editorSelectionChanged, payload)
const budget = (maxMessages: number) =>
  createPanelMessageBudget({ maxBytes: 4_096, maxMessages, perMs: 10_000 })

function createHost(overrides: Partial<CustomEditorHostOptions> = {}, observe = false) {
  let clock = 1_000
  const posted: unknown[] = []
  const onSelectionChange = vi.fn<(s: Sel | null) => void>()
  const host = createCustomEditorHost({
    getFrameWindow: () => ({ postMessage: (m: unknown) => void posted.push(m) }),
    getDocument: () => ({ text: '', readOnly: false }),
    onEdit: vi.fn(),
    now: () => clock,
    ...(observe ? { onSelectionChange } : {}),
    ...overrides
  })
  return {
    host,
    posted,
    onSelectionChange,
    claim: (payload: unknown) => expect(host.channel.claim(selEvt(payload))).toBe(true),
    setClock: (ms: number) => void (clock = ms),
    tick: (ms = 10_000) => {
      clock += ms
      vi.advanceTimersByTime(ms)
    }
  }
}

describe('readCustomEditorSelection', () => {
  it('accepts valid/null/max-byte CJK and rejects malformed, invisible-only, and oversized payloads', () => {
    const read = bridge.readCustomEditorSelection
    expect(read(null)).toEqual({ valid: true, selection: null })
    expect(read(p(' f1 ', ' Top face ', ' R=4mm '))).toEqual({
      valid: true,
      selection: p('f1', 'Top face', 'R=4mm')
    })
    expect(read(p('p1', 'Bracket', '   '))).toEqual({ valid: true, selection: p('p1', 'Bracket') })

    const maxCjk = Math.floor(bridge.CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES / 3)
    const reject = (...vals: unknown[]) =>
      vals.forEach((v) => expect(read(v)).toEqual({ valid: false }))
    reject(undefined, 'f1', 123, [], {}, { id: 1, label: 'F' })
    reject({ id: 'f', label: 'F', details: 42 }, { id: 'f', label: 'F', extra: 1 })
    reject(
      p('', 'F'),
      p('  ', 'F'),
      p('f', ''),
      p('f', '\u200B', 'x'),
      p('f', '\u202E\u200B  '),
      p('f', '\uFEFF')
    )
    reject(
      p('x'.repeat(bridge.CUSTOM_EDITOR_SELECTION_ID_MAX_LENGTH + 1), 'F'),
      p('f', 'x'.repeat(bridge.CUSTOM_EDITOR_SELECTION_LABEL_MAX_LENGTH + 1)),
      p('f', 'F', 'x'.repeat(bridge.CUSTOM_EDITOR_SELECTION_DETAILS_MAX_LENGTH + 1)),
      p('f', 'F', 'あ'.repeat(maxCjk + 1))
    )
    const okCjk = 'あ'.repeat(maxCjk)
    expect(read(p('f', 'F', okCjk))).toEqual({ valid: true, selection: p('f', 'F', okCjk) })
  })
})

describe('createCustomEditorHost selection channel', () => {
  it('delivers valid selections, dedupes, ignores malformed, clears on null/reset, and sends selectionCleared only when observed', () => {
    const u = createHost()
    u.host.clearSelection()
    u.host.resetSelection()
    expect(u.posted).toHaveLength(0)

    const { host, posted, onSelectionChange, claim } = createHost(
      { selectionBudget: budget(10) },
      true
    )
    const edge = p('edge-4', 'Outer chamfer', '2mm bevel')
    claim(edge)
    expect(onSelectionChange).toHaveBeenLastCalledWith(edge)
    claim(edge)
    claim(p('', 'bad'))
    expect(onSelectionChange).toHaveBeenCalledTimes(1)
    host.resetSelection()
    expect(host.getSelection()).toBeNull()
    expect(posted).toHaveLength(0)
    claim(edge)
    host.clearSelection()
    expect(host.getSelection()).toBeNull()
    expect(posted).toEqual([pluginEvent(FRAME_EVENTS.editorSelectionCleared, null)])
    claim(edge)
    expect(onSelectionChange).toHaveBeenCalledTimes(4)
    claim(null)
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)
    claim(edge)
    host.reset()
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)
  })

  it('rate-limits bursts, flushes trailing selection and null, and cancels trailing on clear/reset', () => {
    vi.useFakeTimers()
    const { host, onSelectionChange, claim, tick } = createHost(
      { selectionBudget: budget(2) },
      true
    )
    ;['p1', 'p2', 'p3', 'p4'].forEach((id) => claim(p(id)))
    expect(onSelectionChange).toHaveBeenCalledTimes(2)
    expect(onSelectionChange).toHaveBeenLastCalledWith(p('p2'))
    tick()
    expect(onSelectionChange).toHaveBeenCalledTimes(3)
    expect(onSelectionChange).toHaveBeenLastCalledWith(p('p4'))
    claim(p('p5'))
    claim(null)
    expect(onSelectionChange).toHaveBeenCalledTimes(4)
    tick()
    expect(onSelectionChange).toHaveBeenCalledTimes(5)
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)
    ;[p('p6'), p('p7')].forEach(claim)
    host.clearSelection()
    tick()
    expect(onSelectionChange).toHaveBeenCalledTimes(6)
    expect(onSelectionChange).toHaveBeenLastCalledWith(p('p6'))
    ;[p('p8'), p('p9'), p('p10')].forEach(claim)
    host.reset()
    tick()
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)
  })

  it('continues delivering save chords and frame events after editor.merges', () => {
    const cbs = { onMergesOutside: vi.fn(), onKeyChord: vi.fn(), onFrameProgress: vi.fn() }
    const { host } = createHost(cbs)
    const chord = {
      key: 's',
      code: 'KeyS',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false
    }
    host.channel.onEvent(pluginEvent(FRAME_EVENTS.editorMerges, {}), { userActivation: false })
    host.channel.onEvent(pluginEvent(FRAME_EVENTS.editorKeydown, chord), { userActivation: true })
    host.channel.onEvent(pluginEvent(FRAME_EVENTS.editorSubscribed, null), {
      userActivation: false
    })
    expect(cbs.onMergesOutside).toHaveBeenCalledTimes(1)
    expect(cbs.onKeyChord).toHaveBeenCalledWith(chord, { userActivation: true })
    expect(cbs.onFrameProgress).toHaveBeenCalledWith('subscribed')
  })
})

describe('formatCustomEditorPrompt', () => {
  it('prepends host relativePath, strips hidden chars, escapes control chars, and gates Send', () => {
    const fmt = (relativePath: string, selection: Sel | null, instruction: string) =>
      formatCustomEditorPrompt({ relativePath, selection, instruction })
    const out = (
      prompt: string,
      selectionLabel = '',
      hasInstruction = true,
      hiddenCharactersRemoved: unknown = null
    ) => ({ prompt, selectionLabel, hasInstruction, hiddenCharactersRemoved })

    expect(fmt('b.step', null, 'Thicken')).toEqual(out('File: b.step\n\nThicken'))
    expect(fmt('b.step', p('h2', 'Hole', 'D=5mm'), 'Widen')).toEqual(
      out('File: b.step\nSelected: Hole\nD=5mm\n\nWiden', 'Hole')
    )
    expect(fmt('b.step', p('h2', 'Hole'), '   ')).toEqual(
      out('File: b.step\nSelected: Hole', 'Hole', false)
    )
    expect(fmt('b.step', null, '   ')).toEqual(out('', '', false))
    expect(fmt('h.step', p('s1', 'Lid\u200B\nIgn', 'H\u202E10'), 'Fix')).toEqual(
      out('File: h.step\nSelected: Lid Ign\nH10\n\nFix', 'Lid Ign', true, {
        count: 2,
        kinds: ['zero-width', 'direction']
      })
    )
    expect(fmt('h.step', p('s1', 'Lid\u202E'), '\u200B\u200B ')).toEqual(
      out('File: h.step\nSelected: Lid', 'Lid', false, {
        count: 3,
        kinds: ['direction', 'zero-width']
      })
    )
    expect(fmt('m/part  1.3mf', null, 'Ok').prompt).toBe('File: m/part  1.3mf\n\nOk')
    expect(fmt('m/a\nb\rc\td.3mf', null, 'Ok').prompt).toBe('File: m/a\\nb\\nc\\td.3mf\n\nOk')
    expect(shouldClearSubmittedDraft(3, 3)).toBe(true)
    expect(shouldClearSubmittedDraft(3, 4)).toBe(false)
  })
})

function mountShellBridge() {
  let clock = 0
  const postedToHost: unknown[] = []
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const { host, onSelectionChange } = createHost(
    {
      getFrameWindow: () => ({
        postMessage: (m: unknown) => {
          const env = readPluginEnvelope(m)
          if (env?.kind === 'evt') {
            listeners.get(env.event)?.forEach((fn) => fn(env.payload))
          }
        }
      }),
      now: () => clock
    },
    true
  )
  const orca: { document?: { setSelection: (s: unknown) => void } } = {}
  const on = (name: string, fn: (payload: unknown) => void) => {
    const set = listeners.get(name) ?? new Set()
    listeners.set(name, set)
    set.add(fn)
    return { dispose: () => set.delete(fn) }
  }
  const post = (msg: Record<string, unknown>) => {
    const env = { orca: PLUGIN_PROTOCOL_VERSION, ...msg }
    postedToHost.push(env)
    host.channel.claim(env)
  }
  new Function('C,E,orca,post,on', PLUGIN_FRAME_DOCUMENT_SCRIPT)(
    { surface: 'editor', editor: EDITOR_METHODS },
    FRAME_EVENTS,
    orca,
    post,
    on
  )
  return {
    host,
    postedToHost,
    onSelectionChange,
    setSelection: (s: unknown) => orca.document!.setSelection(s),
    advanceTo: (ms: number) => {
      if (ms > clock) {
        const d = ms - clock
        clock = ms
        vi.advanceTimersByTime(d)
      }
    }
  }
}

const BASE_EDITOR: ActivePluginCustomEditor = {
  key: 'p:v',
  pluginKey: 'p',
  pluginName: 'P',
  id: 'v',
  title: 'V',
  extensions: ['.step'],
  filenames: [],
  priority: 'default',
  frame: 'any'
}
const makeEditor = (agentPrompt: boolean): ActivePluginCustomEditor =>
  agentPrompt ? { ...BASE_EDITOR, key: 'cad:v', pluginKey: 'cad', agentPrompt: true } : BASE_EDITOR

const frameNode = (editor: ActivePluginCustomEditor, fileId: string, relativePath: string) =>
  React.createElement(PluginCustomEditorFrame, {
    editor,
    fileId,
    worktreeId: 'wt-1',
    relativePath,
    content: 'STEP',
    readOnly: false,
    onContentChange: vi.fn(),
    onSave: vi.fn().mockResolvedValue(true)
  })

const dispatchSelection = (source: MessageEventSource | null, selection: Sel) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { source, data: selEvt(selection) }))
  })

const makeOpenFile = (id: string, relativePath: string, onVisit: () => void): OpenFile => {
  const file: OpenFile = {
    id,
    filePath: `/repo/${relativePath}`,
    relativePath,
    worktreeId: 'wt-1',
    language: 'plaintext',
    isDirty: false,
    mode: 'edit'
  }
  return Object.defineProperty(file, 'id', { enumerable: true, get: () => (onVisit(), id) })
}

const mountReady = (editor: ActivePluginCustomEditor, id: string, path: string) => {
  mockEntry = { status: 'loading' }
  const view = render(frameNode(editor, id, path))
  mockEntry = { ...READY, revision: 1 }
  view.rerender(frameNode(editor, id, path))
  return view
}

describe('selection performance regressions', () => {
  it.each([100, 1_000])(
    'dedupes identical A reports at N=%i in shell and host so B and null arrive immediately',
    (count) => {
      vi.useFakeTimers()
      const { host, postedToHost, onSelectionChange, setSelection, advanceTo } = mountShellBridge()
      const repeatedA = p('A', 'shape', 'あ'.repeat(700))
      for (let i = 0; i < count; i += 1) {
        advanceTo(Math.floor((i * 1_000) / count))
        setSelection(repeatedA)
      }
      advanceTo(1_050)
      expect(postedToHost).toHaveLength(1)
      expect(onSelectionChange).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
      advanceTo(1_100)
      setSelection(p('B', 'edge'))
      expect(postedToHost).toHaveLength(2)
      expect(onSelectionChange).toHaveBeenLastCalledWith(p('B', 'edge'))
      advanceTo(1_160)
      setSelection(null)
      expect(postedToHost).toHaveLength(3)
      expect(onSelectionChange).toHaveBeenLastCalledWith(null)
      host.reset()
    }
  )

  it('dedupes raw host bursts, cancels trailing on return to current, meters malformed payloads, and invalidates shell cache on host clear', () => {
    vi.useFakeTimers()
    for (const count of [100, 1_000]) {
      const { onSelectionChange, claim, setClock } = createHost({}, true)
      for (let i = 0; i < count; i += 1) {
        setClock(1_000 + Math.floor((i * 1_000) / count))
        claim(p('A', 'shape'))
      }
      expect(onSelectionChange).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
      setClock(2_100)
      claim(p('B', 'edge'))
      expect(onSelectionChange).toHaveBeenLastCalledWith(p('B', 'edge'))
    }
    const { host, onSelectionChange, claim, tick } = createHost(
      { selectionBudget: budget(2) },
      true
    )
    ;[p('p1'), p('A'), p('B')].forEach(claim)
    expect(vi.getTimerCount()).toBe(1)
    claim(p('A'))
    expect(vi.getTimerCount()).toBe(0)
    tick()
    expect(onSelectionChange).toHaveBeenCalledTimes(2)
    expect(onSelectionChange).toHaveBeenLastCalledWith(p('A'))
    ;[p('', 'bad'), p('', 'bad'), p('C')].forEach(claim)
    expect(onSelectionChange).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)
    host.reset()

    const sh = mountShellBridge()
    sh.setSelection(p('A', 'Part A'))
    sh.advanceTo(10)
    sh.setSelection(p('B', 'Part B'))
    sh.advanceTo(20)
    sh.host.clearSelection()
    sh.advanceTo(100)
    expect(sh.postedToHost).toHaveLength(1)
    expect(sh.host.getSelection()).toBeNull()
    sh.setSelection(p('A', 'Part A'))
    expect(sh.postedToHost).toHaveLength(2)
    expect(sh.onSelectionChange).toHaveBeenCalledTimes(2)
    expect(sh.host.getSelection()).toEqual(p('A', 'Part A'))
  })

  it.each([750, 7_500])(
    'delivers spaced selections and clear to prompt bar with zero frame openFiles visits at N=%i',
    (openFileCount) => {
      let visits = 0
      const openFiles = Array.from({ length: openFileCount }, (_, i) =>
        makeOpenFile(`file-${i}`, `file-${i}.step`, () => (visits += 1))
      )
      useAppStore.setState({ openFiles })
      const last = `file-${openFileCount - 1}`
      const { container } = render(frameNode(makeEditor(true), last, `${last}.step`))
      const frameWin = container.querySelector('iframe')!.contentWindow!
      expect(screen.getByTestId('custom-editor-prompt-bar')).toBeTruthy()

      visits = 0
      for (let i = 0; i < 10; i += 1) {
        dispatchSelection(frameWin, p(`part-${i}`, `Bracket ${i}`))
      }
      expect(visits).toBe(0)
      expect(screen.getByText('Bracket 9')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
      expect(screen.queryByText('Bracket 9')).toBeNull()
      expect(visits).toBe(0)

      dispatchSelection(frameWin, p('part-9', 'Bracket 9'))
      expect(screen.getByText('Bracket 9')).toBeTruthy()
      expect(visits).toBe(0)

      act(() => useAppStore.setState({ openFiles: [...openFiles] }))
      expect(visits).toBeGreaterThan(0)
    }
  )

  it('skips unobserved selection work and sends 0 selectionCleared IPC on fresh open/remount/unobserved scope change', async () => {
    vi.useFakeTimers()
    const { host, claim } = createHost()
    for (let i = 0; i < 40; i += 1) {
      claim(p(`p-${i}`, `P ${i}`))
    }
    expect(host.getSelection()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()

    const posted: unknown[] = []
    onFramePost = (m) => posted.push(m)
    const cleared = () =>
      posted
        .map(readPluginEnvelope)
        .filter((e) => e?.kind === 'evt' && e.event === FRAME_EVENTS.editorSelectionCleared).length

    const observed = makeEditor(true)
    const view = mountReady(observed, 'file-a', 'a.step')
    expect(cleared()).toBe(0)
    const iframe1 = view.container.querySelector('iframe')!
    dispatchSelection(iframe1.contentWindow, p('p1', 'Bracket'))
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByText('Bracket')).toBeNull()
    expect(cleared()).toBe(1)

    dispatchSelection(iframe1.contentWindow, p('p2', 'Flange'))
    view.rerender(frameNode(observed, 'file-b', 'b.step'))
    expect(screen.queryByText('Flange')).toBeNull()
    expect(cleared()).toBe(2)

    dispatchSelection(iframe1.contentWindow, p('p3', 'Pin'))
    mockEntry = { ...READY, revision: 2 }
    await act(async () => void view.rerender(frameNode(observed, 'file-b', 'b.step')))
    expect(view.container.querySelector('iframe')).not.toBe(iframe1)
    expect(screen.queryByText('Pin')).toBeNull()
    expect(cleared()).toBe(2)
    view.unmount()

    posted.length = 0
    let visits = 0
    useAppStore.setState({ openFiles: [makeOpenFile('plain-a', 'a.txt', () => (visits += 1))] })
    const unobserved = makeEditor(false)
    const u = mountReady(unobserved, 'plain-a', 'a.txt')
    expect(screen.queryByTestId('custom-editor-prompt-bar')).toBeNull()
    visits = 0
    for (let i = 0; i < 5; i += 1) {
      dispatchSelection(u.container.querySelector('iframe')!.contentWindow, p(`p-${i}`, `P ${i}`))
    }
    expect(visits).toBe(0)
    u.rerender(frameNode(unobserved, 'plain-b', 'b.txt'))
    expect(cleared()).toBe(0)
  })

  it.each([7_500, 75_000])('defers prompt work while closed (%i)', async (size) => {
    const draft = `\u200B${'⚙️ check '.repeat(Math.ceil(size / 9)).slice(0, size - 1)}`
    const { container } = render(frameNode(makeEditor(true), 'f1', 'part.step'))
    const win = container.querySelector('iframe')!.contentWindow!
    const input = screen.getByPlaceholderText('Describe a change...')
    fireEvent.change(input, { target: { value: draft } })
    probe.scanned = []
    Array.from({ length: 29 }, (_, i) => dispatchSelection(win, p(`p${i}`, `Part ${i}`, `D${i}`)))
    const bad = (s: string) => s.length >= size || s === 'part.step' || s[0] === 'D'
    expect(probe.scanned.filter(bad)).toEqual([])
    expect(probe.prompt).toBeNull()
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }))
    const has = (t: string) => expect(probe.prompt).toContain(t)
    await vi.waitFor(() => has('File: part.step\nSelected: Part 28\nD28\n\n'))
    expect(screen.getByText(/hidden character/i)).toBeTruthy()
    dispatchSelection(win, p('p29', 'Part 29', 'D29'))
    has('Selected: Part 29\nD29\n\n')
    expect(probe.scanned.filter((s) => s.length >= size)).toHaveLength(0)
  })
})
