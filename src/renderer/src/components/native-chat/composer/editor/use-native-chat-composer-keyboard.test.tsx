// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useNativeChatComposerKeyboard } from './use-native-chat-composer-keyboard'

const { toggle } = vi.hoisted(() => ({ toggle: vi.fn() }))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => ({ 'chat.toggleCodexPlanMode': ['Mod+V', 'Shift+Tab'] })
}))
vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))
vi.mock('../controls/NativeChatComposerPlanChip', () => ({
  useNativeChatPlanMode: () => ({ canToggle: true, toggle })
}))

afterEach(() => {
  cleanup()
  toggle.mockClear()
})

type Eligibility = Partial<
  Pick<
    Parameters<typeof useNativeChatComposerKeyboard>[0],
    'agent' | 'autocomplete' | 'disabled' | 'goalMode' | 'launchPrompt' | 'editSession'
  >
> & { composing?: boolean }

function Composer({
  onKeyDown,
  composing = false,
  ...eligibility
}: Eligibility & { onKeyDown: React.KeyboardEventHandler<HTMLElement> }) {
  const imeEnterGesture = useImeEnterGestureOwnership()
  useEffect(() => {
    imeEnterGesture.setComposing(composing)
  }, [imeEnterGesture, composing])
  const [editor, setEditor] = useState<HTMLDivElement | null>(null)
  const { editorKeyDownCapture, inlinePlanKeyDownCapture } = useNativeChatComposerKeyboard({
    agent: 'codex',
    autocomplete: { mode: 'none' },
    disabled: false,
    imeEnterGesture,
    onKeyDown,
    sessionOptionsSnapshot: [],
    sessionOptionsSurface: null,
    textareaRef: { current: null },
    ...eligibility
  })
  return (
    <div onKeyDownCapture={inlinePlanKeyDownCapture}>
      <div onKeyDownCapture={editorKeyDownCapture}>
        <div
          ref={setEditor}
          data-native-chat-prompt-editor="true"
          contentEditable
          suppressContentEditableWarning
        />
      </div>
      {editor && createPortal(<button type="button">File reference</button>, editor)}
      <button type="button">Outside editor</button>
    </div>
  )
}

it('captures the Plan chord from a portaled inline button without intercepting other keys or controls', () => {
  const onKeyDown = vi.fn()
  const view = render(<Composer onKeyDown={onKeyDown} />)
  const file = view.getByRole('button', { name: 'File reference' })
  file.focus()
  expect(fireEvent.keyDown(file, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(onKeyDown).not.toHaveBeenCalled()
  expect(fireEvent.keyDown(file, { key: 'Enter', code: 'Enter' })).toBe(true)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(onKeyDown).not.toHaveBeenCalled()
  const outside = view.getByRole('button', { name: 'Outside editor' })
  expect(fireEvent.keyDown(outside, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(true)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(onKeyDown).not.toHaveBeenCalled()
  const editor = view.container.querySelector('[data-native-chat-prompt-editor]')!
  expect(fireEvent.keyDown(editor, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(2)
})

it.each<{ label: string; eligibility: Eligibility }>([
  { label: 'other agent', eligibility: { agent: 'claude' } },
  {
    label: 'mention picker',
    eligibility: { autocomplete: { mode: 'mention', query: '', triggerKey: '@:0' } }
  },
  {
    label: 'slash picker',
    eligibility: {
      autocomplete: {
        mode: 'slash',
        query: '',
        items: [],
        triggerKey: '/:0',
        prefix: '/',
        dispatchable: true,
        grouped: false,
        commandsEnabled: true,
        skillsEnabled: true,
        skillStatus: 'ready'
      }
    }
  },
  { label: 'IME composition', eligibility: { composing: true } },
  {
    label: 'active goal',
    eligibility: { goalMode: { active: true, exit: () => {}, interceptPick: (pick) => pick } }
  },
  { label: 'launch prompt', eligibility: { launchPrompt: { placeholder: '' } } },
  { label: 'edit session', eligibility: { editSession: { cancel: () => {} } } },
  { label: 'disabled', eligibility: { disabled: true } }
])(
  'does not intercept a Plan chord during $label at the root or a file-reference portal',
  ({ eligibility }) => {
    const view = render(<Composer onKeyDown={() => {}} {...eligibility} />)
    const editor = view.container.querySelector('[data-native-chat-prompt-editor]')!
    const file = view.getByRole('button', { name: 'File reference' })
    const chord = { key: 'Tab', code: 'Tab', shiftKey: true }
    expect(fireEvent.keyDown(editor, chord)).toBe(true)
    expect(fireEvent.keyDown(file, chord)).toBe(true)
    expect(toggle).not.toHaveBeenCalled()
  }
)

it('does not intercept macOS Paste even when retained alongside a working Plan chord', () => {
  const view = render(<Composer onKeyDown={() => {}} />)
  const editor = view.container.querySelector('[data-native-chat-prompt-editor]')!
  const file = view.getByRole('button', { name: 'File reference' })
  const paste = { key: 'v', code: 'KeyV', metaKey: true }
  expect(fireEvent.keyDown(editor, paste)).toBe(true)
  expect(fireEvent.keyDown(file, paste)).toBe(true)
  expect(toggle).not.toHaveBeenCalled()
  expect(fireEvent.keyDown(editor, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(1)
})
