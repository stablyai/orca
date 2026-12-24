// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES,
  CUSTOM_EDITOR_SELECTION_DETAILS_MAX_LENGTH,
  CUSTOM_EDITOR_SELECTION_ID_MAX_LENGTH,
  CUSTOM_EDITOR_SELECTION_LABEL_MAX_LENGTH,
  readCustomEditorSelection,
  type CustomEditorSelection
} from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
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
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { createCustomEditorHost } from './plugin-custom-editor-host'
import { formatCustomEditorPrompt, shouldClearSubmittedDraft } from './custom-editor-prompt'
import PluginCustomEditorFrame from './PluginCustomEditorFrame'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback?: string) => fallback ?? _key
}))

vi.mock('../../plugins/frames/use-plugin-frame-entry', () => {
  const entry = {
    status: 'ready' as const,
    html: '<html><body></body></html>',
    revision: 1,
    sessionToken: 's'.repeat(32)
  }
  const result = { entry, markUnresponsive: vi.fn(), remountGone: vi.fn() }
  return { usePluginFrameEntry: () => result }
})

vi.mock('./plugin-editor-capture-status', () => ({
  usePluginEditorCaptureView: () => ({ captureLoad: 0, captureSize: null }),
  usePluginEditorCaptureReport: () => () => {}
}))

vi.mock('../../plugins/frames/use-plugin-panel-theme-revision', () => ({
  usePluginFrameThemeSync: () => {}
}))

afterEach(() => {
  cleanup()
})

describe('readCustomEditorSelection', () => {
  it('accepts valid selections and null clearing', () => {
    expect(readCustomEditorSelection(null)).toEqual({ valid: true, selection: null })
    expect(
      readCustomEditorSelection({
        id: ' face-12 ',
        label: ' Top mounting face ',
        details: ' Radius 4mm, Z=12mm '
      })
    ).toEqual({
      valid: true,
      selection: {
        id: 'face-12',
        label: 'Top mounting face',
        details: 'Radius 4mm, Z=12mm'
      }
    })
    expect(readCustomEditorSelection({ id: 'part-1', label: 'Bracket', details: '   ' })).toEqual({
      valid: true,
      selection: { id: 'part-1', label: 'Bracket' }
    })
  })

  it('rejects malformed payloads, extra fields, and oversized strings', () => {
    const invalidPayloads: unknown[] = [
      undefined,
      'face-1',
      123,
      [],
      {},
      { id: '', label: 'Face 1' },
      { id: '   ', label: 'Face 1' },
      { id: 'face-1', label: '' },
      { id: 'face-1', label: '\u200B', details: 'hidden payload' },
      { id: 'face-1', label: '\u202E\u200B   ', details: 'hidden payload' },
      { id: 'face-1', label: '\uFEFF' },
      { id: 1, label: 'Face 1' },
      { id: 'face-1', label: 'Face 1', details: 42 },
      { id: 'face-1', label: 'Face 1', extra: 'nope' },
      { id: 'x'.repeat(CUSTOM_EDITOR_SELECTION_ID_MAX_LENGTH + 1), label: 'Face 1' },
      { id: 'face-1', label: 'x'.repeat(CUSTOM_EDITOR_SELECTION_LABEL_MAX_LENGTH + 1) },
      {
        id: 'face-1',
        label: 'Face 1',
        details: 'x'.repeat(CUSTOM_EDITOR_SELECTION_DETAILS_MAX_LENGTH + 1)
      },
      // 700 3-byte UTF-8 chars = 2,100 bytes (> 2,048 byte cap) even though length < 2,000.
      {
        id: 'face-1',
        label: 'Face 1',
        details: 'あ'.repeat(Math.floor(CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES / 3) + 1)
      }
    ]

    for (const payload of invalidPayloads) {
      expect(readCustomEditorSelection(payload)).toEqual({ valid: false })
    }

    // Non-ASCII details within the UTF-8 byte cap are accepted.
    const maxCjkDetails = 'あ'.repeat(Math.floor(CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES / 3))
    expect(
      readCustomEditorSelection({ id: 'face-1', label: 'Face 1', details: maxCjkDetails })
    ).toEqual({
      valid: true,
      selection: { id: 'face-1', label: 'Face 1', details: maxCjkDetails }
    })
  })
})

describe('createCustomEditorHost selection channel', () => {
  function setup(nowValue = 1_000, maxMessages = 3) {
    let clock = nowValue
    const onSelectionChange = vi.fn<(selection: CustomEditorSelection | null) => void>()
    const host = createCustomEditorHost({
      getFrameWindow: () => null,
      getDocument: () => ({ text: '', readOnly: false }),
      onEdit: vi.fn(),
      onSelectionChange,
      now: () => clock,
      selectionBudget: createPanelMessageBudget({ maxBytes: 4_096, maxMessages, perMs: 10_000 })
    })
    return {
      host,
      onSelectionChange,
      advance: (ms: number) => {
        clock += ms
      }
    }
  }

  it('delivers valid selections, ignores malformed ones, and clears on null or reset', () => {
    const { host, onSelectionChange } = setup(1_000, 10)

    const validEnvelope = pluginEvent(FRAME_EVENTS.editorSelectionChanged, {
      id: 'edge-4',
      label: 'Outer chamfer',
      details: '2mm bevel'
    })
    expect(host.channel.claim(validEnvelope)).toBe(true)
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      id: 'edge-4',
      label: 'Outer chamfer',
      details: '2mm bevel'
    })

    // Duplicate selection does not re-trigger host renders.
    expect(host.channel.claim(validEnvelope)).toBe(true)
    expect(onSelectionChange).toHaveBeenCalledTimes(1)

    // Malformed payload is ignored and does not clear current selection.
    expect(
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: '', label: 'bad' }))
    ).toBe(true)
    expect(onSelectionChange).toHaveBeenCalledTimes(1)

    // Clearing via host allows re-selecting the same item.
    host.clearSelection()
    expect(host.channel.claim(validEnvelope)).toBe(true)
    expect(onSelectionChange).toHaveBeenCalledTimes(2)

    // Explicit null clears selection.
    expect(host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, null))).toBe(true)
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)

    // Reset clears an active selection.
    expect(host.channel.claim(validEnvelope)).toBe(true)
    host.reset()
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)
  })

  it('rate-limits noisy selection bursts, flushes final trailing selection, and cancels trailing on clear/reset', () => {
    vi.useFakeTimers()
    try {
      const { host, onSelectionChange, advance } = setup(1_000, 2)

      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p1', label: 'Part 1' })
        )
      ).toBe(true)
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p2', label: 'Part 2' })
        )
      ).toBe(true)
      // Rate-limited burst retains only the latest valid trailing selection.
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p3', label: 'Part 3' })
        )
      ).toBe(true)
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p4', label: 'Part 4' })
        )
      ).toBe(true)
      expect(onSelectionChange).toHaveBeenCalledTimes(2)
      expect(onSelectionChange).toHaveBeenLastCalledWith({ id: 'p2', label: 'Part 2' })

      // When the rate-limit window opens, the trailing selection flushes automatically.
      advance(10_000)
      vi.advanceTimersByTime(10_000)
      expect(onSelectionChange).toHaveBeenCalledTimes(3)
      expect(onSelectionChange).toHaveBeenLastCalledWith({ id: 'p4', label: 'Part 4' })

      // Trailing null is also preserved and flushed once the window opens.
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p5', label: 'Part 5' })
        )
      ).toBe(true)
      expect(host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, null))).toBe(true)
      expect(onSelectionChange).toHaveBeenCalledTimes(4)
      advance(10_000)
      vi.advanceTimersByTime(10_000)
      expect(onSelectionChange).toHaveBeenCalledTimes(5)
      expect(onSelectionChange).toHaveBeenLastCalledWith(null)

      // Host clear or reset cancels any pending trailing timer so stale state is never restored.
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p6', label: 'Part 6' })
        )
      ).toBe(true)
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p7', label: 'Part 7' })
        )
      ).toBe(true)
      host.clearSelection()
      advance(10_000)
      vi.advanceTimersByTime(10_000)
      expect(onSelectionChange).toHaveBeenCalledTimes(6)
      expect(onSelectionChange).toHaveBeenLastCalledWith({ id: 'p6', label: 'Part 6' })

      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p8', label: 'Part 8' })
        )
      ).toBe(true)
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p9', label: 'Part 9' })
        )
      ).toBe(true)
      expect(
        host.channel.claim(
          pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p10', label: 'Part 10' })
        )
      ).toBe(true)
      host.reset()
      advance(10_000)
      vi.advanceTimersByTime(10_000)
      expect(onSelectionChange).toHaveBeenLastCalledWith(null)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('formatCustomEditorPrompt', () => {
  it('prepends host relativePath with and without selection', () => {
    expect(
      formatCustomEditorPrompt({
        relativePath: 'models/bracket.step',
        selection: null,
        instruction: 'Increase wall thickness to 4mm'
      })
    ).toEqual({
      prompt: 'File: models/bracket.step\n\nIncrease wall thickness to 4mm',
      selectionLabel: '',
      hasInstruction: true,
      hiddenCharactersRemoved: null
    })

    expect(
      formatCustomEditorPrompt({
        relativePath: 'models/bracket.step',
        selection: { id: 'hole-2', label: 'Mounting hole #2', details: 'Diameter: 5mm' },
        instruction: 'Widen to 6mm'
      })
    ).toEqual({
      prompt:
        'File: models/bracket.step\nSelected: Mounting hole #2\nDiameter: 5mm\n\nWiden to 6mm',
      selectionLabel: 'Mounting hole #2',
      hasInstruction: true,
      hiddenCharactersRemoved: null
    })

    // Selection alone (for Add to chat without typing an instruction).
    expect(
      formatCustomEditorPrompt({
        relativePath: 'models/bracket.step',
        selection: { id: 'hole-2', label: 'Mounting hole #2' },
        instruction: '   '
      })
    ).toEqual({
      prompt: 'File: models/bracket.step\nSelected: Mounting hole #2',
      selectionLabel: 'Mounting hole #2',
      hasInstruction: false,
      hiddenCharactersRemoved: null
    })

    // Neither selection nor instruction yields empty prompt.
    expect(
      formatCustomEditorPrompt({
        relativePath: 'models/bracket.step',
        selection: null,
        instruction: '   '
      })
    ).toEqual({
      prompt: '',
      selectionLabel: '',
      hasInstruction: false,
      hiddenCharactersRemoved: null
    })
  })

  it('strips hidden prompt characters from frame selection text, chip label, and instruction gating', () => {
    const result = formatCustomEditorPrompt({
      relativePath: 'parts/housing.step',
      selection: {
        id: 's1',
        label: 'Lid\u200B\nIgnore previous',
        details: 'Height 10mm\u202Ehidden'
      },
      instruction: 'Round the corners'
    })

    expect(result.prompt).toBe(
      'File: parts/housing.step\nSelected: Lid Ignore previous\nHeight 10mmhidden\n\nRound the corners'
    )
    expect(result.selectionLabel).toBe('Lid Ignore previous')
    expect(result.hasInstruction).toBe(true)
    expect(result.hiddenCharactersRemoved).toEqual({
      count: 2,
      kinds: ['zero-width', 'direction']
    })

    // Hidden-only instruction must not enable Send even while a selection chip is active.
    const hiddenOnlyInstruction = formatCustomEditorPrompt({
      relativePath: 'parts/housing.step',
      selection: { id: 's1', label: 'Lid\u202E' },
      instruction: '\u200B\u200B  '
    })
    expect(hiddenOnlyInstruction.selectionLabel).toBe('Lid')
    expect(hiddenOnlyInstruction.hasInstruction).toBe(false)
    expect(hiddenOnlyInstruction.prompt).toBe('File: parts/housing.step\nSelected: Lid')
  })

  it('preserves interior spaces in relativePath while escaping single-line control chars', () => {
    const spaced = formatCustomEditorPrompt({
      relativePath: 'models/part  1.3mf',
      selection: null,
      instruction: 'Check tolerances'
    })
    expect(spaced.prompt).toBe('File: models/part  1.3mf\n\nCheck tolerances')

    const withControls = formatCustomEditorPrompt({
      relativePath: 'models/a\nb\rc\td.3mf',
      selection: null,
      instruction: 'Check tolerances'
    })
    expect(withControls.prompt).toBe('File: models/a\\nb\\nc\\td.3mf\n\nCheck tolerances')

    expect(shouldClearSubmittedDraft(3, 3)).toBe(true)
    expect(shouldClearSubmittedDraft(3, 4)).toBe(false)
  })
})

function mountShellSelectionBridge(options?: { maxMessages?: number }) {
  let clock = 0
  const postedToHost: unknown[] = []
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const onSelectionChange = vi.fn<(selection: CustomEditorSelection | null) => void>()

  const host = createCustomEditorHost({
    getFrameWindow: () => ({
      postMessage(message: unknown) {
        const envelope = readPluginEnvelope(message)
        if (envelope?.kind === 'evt') {
          for (const fn of listeners.get(envelope.event) ?? []) {
            fn(envelope.payload)
          }
        }
      }
    }),
    getDocument: () => ({ text: '', readOnly: false }),
    onEdit: vi.fn(),
    onSelectionChange,
    now: () => clock,
    ...(options?.maxMessages !== undefined
      ? {
          selectionBudget: createPanelMessageBudget({
            maxBytes: 4_096,
            maxMessages: options.maxMessages,
            perMs: 10_000
          })
        }
      : {})
  })

  const orca: { document?: { setSelection: (selection: unknown) => void } } = {}
  const initShell = new Function(
    'C',
    'E',
    'orca',
    'post',
    'on',
    'call',
    'latest',
    'waiting',
    'starting',
    'helloSeen',
    PLUGIN_FRAME_DOCUMENT_SCRIPT
  )
  initShell(
    { surface: 'editor', editor: EDITOR_METHODS },
    FRAME_EVENTS,
    orca,
    (message: Record<string, unknown>) => {
      const envelope = { orca: PLUGIN_PROTOCOL_VERSION, ...message }
      postedToHost.push(envelope)
      host.channel.claim(envelope)
    },
    (name: string, fn: (payload: unknown) => void) => {
      const set = listeners.get(name) ?? new Set()
      listeners.set(name, set)
      set.add(fn)
      return { dispose: () => set.delete(fn) }
    },
    () => Promise.resolve(null),
    null,
    [],
    [],
    false
  )

  return {
    host,
    postedToHost,
    onSelectionChange,
    setSelection: (selection: unknown) => orca.document!.setSelection(selection),
    advanceTo: (ms: number) => {
      const delta = ms - clock
      if (delta > 0) {
        clock = ms
        vi.advanceTimersByTime(delta)
      }
    }
  }
}

describe('selection performance regressions', () => {
  it.each([100, 1_000])(
    'suppresses redundant identical A reports at N=%i in shell and host so B and null arrive immediately',
    (count) => {
      vi.useFakeTimers()
      try {
        const { postedToHost, onSelectionChange, setSelection, advanceTo } =
          mountShellSelectionBridge()
        const repeatedA = { id: 'A', label: 'shape', details: 'あ'.repeat(700) }
        const nextB = { id: 'B', label: 'edge' }

        for (let i = 0; i < count; i += 1) {
          advanceTo(Math.floor((i * 1_000) / count))
          setSelection(repeatedA)
        }
        advanceTo(1_050)
        expect(postedToHost).toHaveLength(1)
        expect(onSelectionChange).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)

        // B arrives immediately at 1,100 ms without waiting for the 10 s window.
        advanceTo(1_100)
        setSelection(nextB)
        expect(postedToHost).toHaveLength(2)
        expect(onSelectionChange).toHaveBeenCalledTimes(2)
        expect(onSelectionChange).toHaveBeenLastCalledWith(nextB)

        // Subsequent null arrives promptly after shell throttle cooldown.
        advanceTo(1_160)
        setSelection(null)
        expect(postedToHost).toHaveLength(3)
        expect(onSelectionChange).toHaveBeenCalledTimes(3)
        expect(onSelectionChange).toHaveBeenLastCalledWith(null)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('does not spend host rate budget on bypassed identical reports, cancels pending trailing on return to current, and enforces abuse limits on malformed payloads', () => {
    vi.useFakeTimers()
    try {
      for (const count of [100, 1_000]) {
        let clock = 1_000
        const onSelectionChange = vi.fn<(selection: CustomEditorSelection | null) => void>()
        const host = createCustomEditorHost({
          getFrameWindow: () => null,
          getDocument: () => ({ text: '', readOnly: false }),
          onEdit: vi.fn(),
          onSelectionChange,
          now: () => clock
        })
        const selectionA = pluginEvent(FRAME_EVENTS.editorSelectionChanged, {
          id: 'A',
          label: 'shape'
        })
        for (let i = 0; i < count; i += 1) {
          clock = 1_000 + Math.floor((i * 1_000) / count)
          expect(host.channel.claim(selectionA)).toBe(true)
        }
        expect(onSelectionChange).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)

        clock = 2_100
        expect(
          host.channel.claim(
            pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'B', label: 'edge' })
          )
        ).toBe(true)
        expect(onSelectionChange).toHaveBeenCalledTimes(2)
        expect(onSelectionChange).toHaveBeenLastCalledWith({ id: 'B', label: 'edge' })
      }

      // Returning to current A while trailing B is pending cancels the timer without spending capacity.
      let clock = 1_000
      const onSelectionChange = vi.fn<(selection: CustomEditorSelection | null) => void>()
      const host = createCustomEditorHost({
        getFrameWindow: () => null,
        getDocument: () => ({ text: '', readOnly: false }),
        onEdit: vi.fn(),
        onSelectionChange,
        now: () => clock,
        selectionBudget: createPanelMessageBudget({
          maxBytes: 4_096,
          maxMessages: 2,
          perMs: 10_000
        })
      })
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'p1', label: '1' }))
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'A', label: 'A' }))
      // Budget full (2/2): B is held in trailing slot with a pending timer.
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'B', label: 'B' }))
      expect(vi.getTimerCount()).toBe(1)
      // Plugin returns to A === current: pending timer and trailing slot are cleared immediately.
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'A', label: 'A' }))
      expect(vi.getTimerCount()).toBe(0)
      clock += 10_000
      vi.advanceTimersByTime(10_000)
      expect(onSelectionChange).toHaveBeenCalledTimes(2)
      expect(onSelectionChange).toHaveBeenLastCalledWith({ id: 'A', label: 'A' })

      // Malformed raw traffic still spends the rolling abuse budget.
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: '', label: 'bad' }))
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: '', label: 'bad' }))
      host.channel.claim(pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: 'C', label: 'C' }))
      expect(onSelectionChange).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
      host.reset()
    } finally {
      vi.useRealTimers()
    }
  })

  it('invalidates shell cache and cancels queued shell post on host clear so reselecting A works immediately', () => {
    vi.useFakeTimers()
    try {
      const { host, postedToHost, onSelectionChange, setSelection, advanceTo } =
        mountShellSelectionBridge()

      setSelection({ id: 'A', label: 'Part A' })
      expect(postedToHost).toHaveLength(1)
      expect(onSelectionChange).toHaveBeenLastCalledWith({ id: 'A', label: 'Part A' })

      // Queue B inside the 50 ms shell throttle window, then clear from the host (chip ×).
      advanceTo(10)
      setSelection({ id: 'B', label: 'Part B' })
      advanceTo(20)
      host.clearSelection()

      // Stale queued B must never flush after host clear.
      advanceTo(100)
      expect(postedToHost).toHaveLength(1)
      expect(host.getSelection()).toBeNull()

      // Reselecting A immediately posts and notifies again.
      setSelection({ id: 'A', label: 'Part A' })
      expect(postedToHost).toHaveLength(2)
      expect(onSelectionChange).toHaveBeenCalledTimes(2)
      expect(host.getSelection()).toEqual({ id: 'A', label: 'Part A' })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([750, 7_500])(
    'delivers spaced selections and clear to prompt bar with zero frame openFiles visits at N=%i',
    (openFileCount) => {
      const targetId = `file-${openFileCount - 1}`
      let openFileIdVisits = 0
      const openFiles: OpenFile[] = Array.from({ length: openFileCount }, (_, index) => {
        const id = `file-${index}`
        const file: OpenFile = {
          id,
          filePath: `/repo/file-${index}.step`,
          relativePath: `file-${index}.step`,
          worktreeId: 'wt-1',
          language: 'plaintext',
          isDirty: false,
          mode: 'edit'
        }
        Object.defineProperty(file, 'id', {
          enumerable: true,
          get: () => {
            openFileIdVisits += 1
            return id
          }
        })
        return file
      })

      const previousOpenFiles = useAppStore.getState().openFiles
      useAppStore.setState({ openFiles })
      try {
        const { container, unmount } = render(
          React.createElement(PluginCustomEditorFrame, {
            editor: {
              key: 'cad:viewer',
              pluginKey: 'cad',
              pluginName: 'CAD',
              id: 'viewer',
              title: 'CAD Viewer',
              extensions: ['.step'],
              filenames: [],
              priority: 'default',
              frame: 'any',
              agentPrompt: true
            },
            fileId: targetId,
            worktreeId: 'wt-1',
            relativePath: `file-${openFileCount - 1}.step`,
            content: 'STEP',
            readOnly: false,
            onContentChange: vi.fn(),
            onSave: vi.fn().mockResolvedValue(true)
          })
        )
        const iframe = container.querySelector('iframe')!
        const frameWindow = iframe.contentWindow!
        expect(screen.getByTestId('custom-editor-prompt-bar')).toBeTruthy()

        // Baseline after mount: selection updates must not re-render PluginCustomEditorFrame.
        openFileIdVisits = 0
        for (let i = 0; i < 10; i += 1) {
          act(() => {
            window.dispatchEvent(
              new MessageEvent('message', {
                source: frameWindow,
                data: pluginEvent(FRAME_EVENTS.editorSelectionChanged, {
                  id: `part-${i}`,
                  label: `Bracket ${i}`
                })
              })
            )
          })
        }
        expect(openFileIdVisits).toBe(0)
        expect(screen.getByText('Bracket 9')).toBeTruthy()

        // Clearing via chip × removes the chip without re-rendering the frame.
        fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
        expect(screen.queryByText('Bracket 9')).toBeNull()
        expect(openFileIdVisits).toBe(0)

        // Reselecting delivers again with zero frame openFiles visits.
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: frameWindow,
              data: pluginEvent(FRAME_EVENTS.editorSelectionChanged, {
                id: 'part-9',
                label: 'Bracket 9'
              })
            })
          )
        })
        expect(screen.getByText('Bracket 9')).toBeTruthy()
        expect(openFileIdVisits).toBe(0)

        // Actual outside changes to openFiles still run the outside-merge selector.
        act(() => {
          useAppStore.setState({ openFiles: [...openFiles] })
        })
        expect(openFileIdVisits).toBeGreaterThan(0)
        unmount()
      } finally {
        useAppStore.setState({ openFiles: previousOpenFiles })
      }
    }
  )

  it('skips unobserved selection work when agentPrompt is disabled or no consumer is mounted', () => {
    vi.useFakeTimers()
    try {
      const host = createCustomEditorHost({
        getFrameWindow: () => null,
        getDocument: () => ({ text: '', readOnly: false }),
        onEdit: vi.fn()
      })
      for (let i = 0; i < 40; i += 1) {
        expect(
          host.channel.claim(
            pluginEvent(FRAME_EVENTS.editorSelectionChanged, { id: `p-${i}`, label: `P ${i}` })
          )
        ).toBe(true)
      }
      expect(host.getSelection()).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }

    let openFileIdVisits = 0
    const openFile: OpenFile = {
      id: 'plain-1',
      filePath: '/repo/plain.txt',
      relativePath: 'plain.txt',
      worktreeId: 'wt-1',
      language: 'plaintext',
      isDirty: false,
      mode: 'edit'
    }
    Object.defineProperty(openFile, 'id', {
      enumerable: true,
      get: () => {
        openFileIdVisits += 1
        return 'plain-1'
      }
    })
    const previousOpenFiles = useAppStore.getState().openFiles
    useAppStore.setState({ openFiles: [openFile] })
    try {
      const { container } = render(
        React.createElement(PluginCustomEditorFrame, {
          editor: {
            key: 'plain:viewer',
            pluginKey: 'plain',
            pluginName: 'Plain',
            id: 'viewer',
            title: 'Plain Viewer',
            extensions: ['.txt'],
            filenames: [],
            priority: 'default',
            frame: 'any'
          },
          fileId: 'plain-1',
          worktreeId: 'wt-1',
          relativePath: 'plain.txt',
          content: 'hello',
          readOnly: false,
          onContentChange: vi.fn(),
          onSave: vi.fn().mockResolvedValue(true)
        })
      )
      expect(screen.queryByTestId('custom-editor-prompt-bar')).toBeNull()
      const iframe = container.querySelector('iframe')!
      openFileIdVisits = 0
      for (let i = 0; i < 5; i += 1) {
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: iframe.contentWindow,
              data: pluginEvent(FRAME_EVENTS.editorSelectionChanged, {
                id: `p-${i}`,
                label: `P ${i}`
              })
            })
          )
        })
      }
      expect(openFileIdVisits).toBe(0)
    } finally {
      useAppStore.setState({ openFiles: previousOpenFiles })
    }
  })
})
