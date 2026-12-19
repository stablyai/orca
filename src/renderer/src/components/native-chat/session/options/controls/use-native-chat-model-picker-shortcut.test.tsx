// @vitest-environment happy-dom

import { useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getKeybindingDefinition } from '../../../../../../../shared/keybindings/definitions'
import type { KeybindingOverrides } from '../../../../../../../shared/keybindings/types'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'
import { TooltipProvider } from '../../../../ui/tooltip'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../../subagents/native-chat-open-subagent'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

const DEFAULT_KEYBINDINGS: KeybindingOverrides = useAppStore.getState().keybindings

afterEach(() => {
  cleanup()
  useAppStore.setState({ keybindings: DEFAULT_KEYBINDINGS })
  vi.restoreAllMocks()
})

const opt = (
  id: string,
  kind: SessionOptionDescriptor['kind'],
  category?: SessionOptionDescriptor['category'],
  settable = true
): SessionOptionDescriptor => ({
  id,
  category,
  label: id,
  transport: 'agent-session',
  settable,
  valueSource: 'reported',
  kind
})

function buildSnapshot(
  settable = true,
  modelChoices: readonly [string, ...string[]] = ['Sonnet 5.5', 'Opus 5.5']
): SessionOptionDescriptor[] {
  return [
    opt(
      'model',
      {
        type: 'select',
        currentValue: modelChoices[0],
        choices: modelChoices.map((value) => ({ value, label: value }))
      },
      'model',
      settable
    ),
    opt(
      'effort',
      {
        type: 'select',
        currentValue: 'medium',
        choices: ['low', 'medium', 'high'].map((value) => ({ value, label: value }))
      },
      'thought_level',
      settable
    )
  ]
}

function createStaticSurface(initialSnapshot: SessionOptionDescriptor[]): SessionOptionsSurface {
  return {
    getSnapshot: () => initialSnapshot,
    subscribe: () => () => {},
    setOption: async () => ({ ok: true, snapshot: initialSnapshot }),
    invokeAction: async () => ({ ok: true, snapshot: initialSnapshot })
  }
}

function buildHarnessSwitch(): NativeChatHarnessSwitchControl {
  return {
    activeAgent: 'claude',
    selectedAgent: 'claude',
    pendingSwitch: null,
    switching: false,
    entries: [
      {
        agent: 'claude',
        label: 'Claude',
        rows: [],
        surfaces: ['chat'],
        defaultSurface: 'chat',
        terminal: {},
        structured: {},
        catalog: { origin: 'unknown' },
        catalogRead: 'settled'
      }
    ],
    switchTo: async () => true
  }
}

function modEventInit(): { metaKey?: boolean; ctrlKey?: boolean } {
  return getShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true }
}

function fireOpenModelPickerShortcut(
  target: EventTarget,
  extra: KeyboardEventInit = {}
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: '/',
    code: 'Slash',
    bubbles: true,
    cancelable: true,
    ...modEventInit(),
    ...extra
  })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

type HarnessProps = {
  onSet?: (id: string, value: unknown) => void
  focusComposer?: () => void
  withHarnessSwitch?: boolean
  settable?: boolean
  hideTrigger?: 'hidden' | 'inert' | null
  showSubagentSheet?: boolean
}

function PickerShortcutHarness({
  onSet,
  focusComposer,
  withHarnessSwitch = false,
  settable = true,
  hideTrigger = null,
  showSubagentSheet = false
}: HarnessProps) {
  const [snapshot, setSnapshot] = useState(() => buildSnapshot(settable))
  const [draft, setDraft] = useState('Keep this draft')
  const surface: SessionOptionsSurface = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    setOption: async (id, value) => {
      onSet?.(id, value)
      setSnapshot((current) =>
        current.map((row) =>
          row.id === id && row.kind.type === 'select'
            ? { ...row, kind: { ...row.kind, currentValue: String(value) } }
            : row
        )
      )
      return { ok: true, snapshot }
    },
    invokeAction: async () => ({ ok: true, snapshot })
  }
  const harnessSwitch = withHarnessSwitch ? buildHarnessSwitch() : null
  const pickers = (
    <NativeChatSessionOptionPickers
      surface={surface}
      snapshot={snapshot}
      isWorking={false}
      focusComposer={focusComposer}
      harnessSwitch={harnessSwitch}
    />
  )

  return (
    <TooltipProvider>
      <button type="button" data-testid="outside-button">
        Outside
      </button>
      <input aria-label="Outside input" data-testid="outside-input" />
      <div data-native-chat-root="true">
        <input aria-label="Find in chat" data-testid="find-input" />
        {showSubagentSheet ? <div {...{ [NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE]: '' }} /> : null}
        <div data-native-chat-composer-scope="chat-scope">
          <textarea
            aria-label="Composer"
            data-testid="composer"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {hideTrigger === 'hidden' ? (
            <div hidden>{pickers}</div>
          ) : hideTrigger === 'inert' ? (
            <div inert>{pickers}</div>
          ) : (
            pickers
          )}
        </div>
      </div>
    </TooltipProvider>
  )
}

describe('useNativeChatModelPickerShortcut', () => {
  it('provides localized settings title copy for chat.openModelPicker', () => {
    const definition = getKeybindingDefinition('chat.openModelPicker')
    expect(definition).not.toBeNull()
    expect(localizedKeybindingTitle(definition!)).toBe('Open model and effort picker')
  })

  it('opens the standard popover from the focused composer, focuses search, filters and selects a model without losing draft text', async () => {
    useAppStore.setState({ keybindings: { 'chat.openModelPicker': ['Mod+/'] } })
    const onSet = vi.fn()
    const user = userEvent.setup({ delay: null })
    render(<PickerShortcutHarness onSet={onSet} />)

    const composer = screen.getByTestId('composer')
    act(() => composer.focus())

    const event = fireOpenModelPickerShortcut(composer)
    expect(event.defaultPrevented).toBe(true)

    const search = await waitFor(() => {
      const input = document.querySelector<HTMLElement>('[cmdk-input]')
      expect(input).not.toBeNull()
      expect(document.activeElement).toBe(input)
      return input!
    })

    await user.type(search, 'Opus')
    await user.keyboard('{Enter}')

    expect(onSet).toHaveBeenCalledWith('model', 'Opus 5.5')
    expect(composer).toHaveProperty('value', 'Keep this draft')
  })

  it('opens the harnessSwitch popover from the focused composer, focuses search, filters and selects a model without losing draft text', async () => {
    useAppStore.setState({ keybindings: { 'chat.openModelPicker': ['Mod+/'] } })
    const onSet = vi.fn()
    const user = userEvent.setup({ delay: null })
    render(<PickerShortcutHarness onSet={onSet} withHarnessSwitch />)

    const composer = screen.getByTestId('composer')
    act(() => composer.focus())

    const event = fireOpenModelPickerShortcut(composer)
    expect(event.defaultPrevented).toBe(true)

    const search = await waitFor(() => {
      const input = document.querySelector<HTMLElement>('[cmdk-input]')
      expect(input).not.toBeNull()
      expect(document.activeElement).toBe(input)
      return input!
    })

    await user.type(search, 'Opus')
    await user.keyboard('{Enter}')

    expect(onSet).toHaveBeenCalledWith('model', 'Opus 5.5')
    expect(composer).toHaveProperty('value', 'Keep this draft')
  })

  it('returns focus to the composer on Escape after shortcut open, preserves trigger-click Escape, and respects outside focus clicks', async () => {
    useAppStore.setState({ keybindings: { 'chat.openModelPicker': ['Mod+/'] } })
    const focusComposer = vi.fn()
    const user = userEvent.setup({ delay: null })
    render(<PickerShortcutHarness focusComposer={focusComposer} />)

    const composer = screen.getByTestId('composer')
    act(() => composer.focus())

    // 1. Shortcut open -> Escape closes and returns focus to composer.
    fireOpenModelPickerShortcut(composer)
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).not.toBeNull()
    })
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).toBeNull()
    })
    expect(focusComposer).toHaveBeenCalledTimes(1)

    // 2. Manual trigger click open -> Escape closes without forcing focusComposer.
    focusComposer.mockClear()
    const trigger = screen.getByRole('button', { name: /Sonnet 5\.5/i })
    await user.click(trigger)
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).not.toBeNull()
    })
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).toBeNull()
    })
    expect(focusComposer).not.toHaveBeenCalled()

    // 3. Shortcut open -> clicking an outside focusable element keeps outside focus.
    focusComposer.mockClear()
    act(() => composer.focus())
    fireOpenModelPickerShortcut(composer)
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).not.toBeNull()
    })
    const outsideButton = screen.getByTestId('outside-button')
    await user.click(outsideButton)
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).toBeNull()
    })
    expect(focusComposer).not.toHaveBeenCalled()
  })

  it('does not fire when unbound, non-openable, repeating, composing, hidden/inert, outside root, under subagent sheet, or in non-composer input', () => {
    const composer = () => screen.getByTestId('composer')

    // Unbound by default ({})
    useAppStore.setState({ keybindings: {} })
    const first = render(<PickerShortcutHarness />)
    act(() => composer().focus())
    expect(fireOpenModelPickerShortcut(composer()).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    first.unmount()

    useAppStore.setState({ keybindings: { 'chat.openModelPicker': ['Mod+/'] } })

    // canOpen is false (not settable, no harnessSwitch)
    const notOpenable = render(<PickerShortcutHarness settable={false} />)
    act(() => composer().focus())
    expect(fireOpenModelPickerShortcut(composer()).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    notOpenable.unmount()

    // repeat: true
    const repeating = render(<PickerShortcutHarness />)
    act(() => composer().focus())
    expect(fireOpenModelPickerShortcut(composer(), { repeat: true }).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()

    // IME composing: isComposing: true and keyCode: 229
    expect(fireOpenModelPickerShortcut(composer(), { isComposing: true }).defaultPrevented).toBe(
      false
    )
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    const ime229 = new KeyboardEvent('keydown', {
      key: '/',
      code: 'Slash',
      bubbles: true,
      cancelable: true,
      ...modEventInit()
    })
    Object.defineProperty(ime229, 'keyCode', { value: 229 })
    act(() => {
      composer().dispatchEvent(ime229)
    })
    expect(ime229.defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()

    // Focus outside [data-native-chat-root="true"]
    const outsideInput = screen.getByTestId('outside-input')
    act(() => outsideInput.focus())
    expect(fireOpenModelPickerShortcut(outsideInput).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()

    // Focus in non-composer <input> (Find bar) inside chat root
    const findInput = screen.getByTestId('find-input')
    act(() => findInput.focus())
    expect(fireOpenModelPickerShortcut(findInput).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    repeating.unmount()

    // Trigger inside [hidden]
    const hidden = render(<PickerShortcutHarness hideTrigger="hidden" />)
    act(() => composer().focus())
    expect(fireOpenModelPickerShortcut(composer()).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    hidden.unmount()

    // Trigger inside [inert]
    const inert = render(<PickerShortcutHarness hideTrigger="inert" />)
    act(() => composer().focus())
    expect(fireOpenModelPickerShortcut(composer()).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    inert.unmount()

    // Subagent sheet open inside chat root
    const sheet = render(<PickerShortcutHarness showSubagentSheet />)
    act(() => composer().focus())
    expect(fireOpenModelPickerShortcut(composer()).defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    sheet.unmount()
  })

  it('ignores shortcuts originating in another composer scope and lets that scope open its own picker', async () => {
    useAppStore.setState({ keybindings: { 'chat.openModelPicker': ['Mod+/'] } })

    function CrossComposerScopeHarness({
      withInlinePicker = false
    }: {
      withInlinePicker?: boolean
    }) {
      const [mainSnapshot] = useState(() => buildSnapshot(true, ['Main Sonnet', 'Main Opus']))
      const [inlineSnapshot] = useState(() => buildSnapshot(true, ['Inline Haiku', 'Inline Opus']))
      const [mainSurface] = useState(() => createStaticSurface(mainSnapshot))
      const [inlineSurface] = useState(() => createStaticSurface(inlineSnapshot))

      return (
        <TooltipProvider>
          <div data-native-chat-root="true">
            <div data-native-chat-composer-scope="main">
              <textarea aria-label="Main composer" data-testid="main-composer" defaultValue="" />
              <NativeChatSessionOptionPickers
                surface={mainSurface}
                snapshot={mainSnapshot}
                isWorking={false}
              />
            </div>
            <div data-native-chat-composer-scope="inline-edit">
              <button type="button" data-testid="inline-action">
                Inline action
              </button>
              {withInlinePicker ? (
                <NativeChatSessionOptionPickers
                  surface={inlineSurface}
                  snapshot={inlineSnapshot}
                  isWorking={false}
                />
              ) : null}
            </div>
          </div>
        </TooltipProvider>
      )
    }

    // 1. Without a second picker mounted, chord on non-editable button in inline-edit does not open main picker.
    const singlePicker = render(<CrossComposerScopeHarness />)
    const inlineButton = screen.getByRole('button', { name: 'Inline action' })
    act(() => inlineButton.focus())

    const ignoredEvent = fireOpenModelPickerShortcut(inlineButton)
    expect(ignoredEvent.defaultPrevented).toBe(false)
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    expect(screen.getByRole('button', { name: /Main Sonnet/i }).getAttribute('aria-expanded')).toBe(
      'false'
    )

    // Pressing the chord inside main still opens the main picker.
    const mainComposer = screen.getByTestId('main-composer')
    act(() => mainComposer.focus())
    const mainEvent = fireOpenModelPickerShortcut(mainComposer)
    expect(mainEvent.defaultPrevented).toBe(true)
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).not.toBeNull()
    })
    expect(screen.getByRole('button', { name: /Main Sonnet/i }).getAttribute('aria-expanded')).toBe(
      'true'
    )
    expect(screen.getByText('Main Opus')).toBeTruthy()
    singlePicker.unmount()

    // 2. With a second picker mounted inside inline-edit, chord on inline-action opens the inline picker.
    render(<CrossComposerScopeHarness withInlinePicker />)
    const inlineButtonTwo = screen.getByRole('button', { name: 'Inline action' })
    act(() => inlineButtonTwo.focus())

    const inlineEvent = fireOpenModelPickerShortcut(inlineButtonTwo)
    expect(inlineEvent.defaultPrevented).toBe(true)
    await waitFor(() => {
      expect(document.querySelector('[cmdk-input]')).not.toBeNull()
    })
    expect(
      screen.getByRole('button', { name: /Inline Haiku/i }).getAttribute('aria-expanded')
    ).toBe('true')
    expect(screen.getByRole('button', { name: /Main Sonnet/i }).getAttribute('aria-expanded')).toBe(
      'false'
    )
    expect(screen.getByText('Inline Opus')).toBeTruthy()
    expect(screen.queryByText('Main Opus')).toBeNull()
  })
})
