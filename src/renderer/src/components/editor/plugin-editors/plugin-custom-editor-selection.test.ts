import { describe, expect, it, vi } from 'vitest'
import {
  CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES,
  CUSTOM_EDITOR_SELECTION_DETAILS_MAX_LENGTH,
  CUSTOM_EDITOR_SELECTION_ID_MAX_LENGTH,
  CUSTOM_EDITOR_SELECTION_LABEL_MAX_LENGTH,
  readCustomEditorSelection,
  type CustomEditorSelection
} from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { createPanelMessageBudget } from '../../../../../shared/plugins/frames/plugin-panel-message-budget'
import { pluginEvent } from '../../../../../shared/plugins/frames/plugin-protocol'
import { createCustomEditorHost } from './plugin-custom-editor-host'
import { formatCustomEditorPrompt, shouldClearSubmittedDraft } from './custom-editor-prompt'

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
