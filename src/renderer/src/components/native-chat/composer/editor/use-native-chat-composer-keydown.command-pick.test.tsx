// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function PickerComposer({
  items,
  completePickerItem,
  dispatchPickerCommand
}: {
  items: NativeChatPickerItem[]
  completePickerItem: (item: NativeChatPickerItem) => void
  dispatchPickerCommand: (item: Extract<NativeChatPickerItem, { kind: 'command' }>) => void
}) {
  const onKeyDown = useNativeChatComposerKeyDown({
    autocomplete: {
      mode: 'slash',
      query: '',
      items,
      triggerKey: '/:0',
      prefix: '/',
      dispatchable: true,
      grouped: false,
      commandsEnabled: true,
      skillsEnabled: false,
      skillStatus: 'ready'
    },
    mentionFiles: { files: [], loading: false, failed: false },
    completeMention: () => {},
    activeSuggestion: 0,
    draft: '/',
    isComposing: () => false,
    completePickerItem,
    dispatchPickerCommand,
    dismissPicker: () => {},
    interrupt: () => {},
    send: () => {},
    setActiveSuggestion: () => {},
    setDraft: () => {},
    setCaret: () => {}
  })
  return <textarea aria-label="Message" value="/" onChange={() => {}} onKeyDown={onKeyDown} />
}

function commandItem(
  name: string,
  options: { insertOnPick?: true } = {}
): Extract<NativeChatPickerItem, { kind: 'command' }> {
  return {
    kind: 'command',
    id: `command:${name}`,
    name,
    token: `/${name}`,
    skillCollision: false,
    ...options
  }
}

function pressEnter(): void {
  const composer = screen.getByRole('textbox', { name: 'Message' })
  composer.focus()
  act(() => {
    composer.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
  })
}

describe('slash command Enter handling', () => {
  it('inserts prompt-taking commands while immediate commands still dispatch', () => {
    const completePickerItem = vi.fn()
    const dispatchPickerCommand = vi.fn()
    const swarm = commandItem('swarm', { insertOnPick: true })
    const compact = commandItem('compact')

    const view = render(
      <PickerComposer
        items={[swarm]}
        completePickerItem={completePickerItem}
        dispatchPickerCommand={dispatchPickerCommand}
      />
    )
    pressEnter()
    expect(completePickerItem).toHaveBeenCalledWith(swarm)
    expect(dispatchPickerCommand).not.toHaveBeenCalled()

    view.rerender(
      <PickerComposer
        items={[compact]}
        completePickerItem={completePickerItem}
        dispatchPickerCommand={dispatchPickerCommand}
      />
    )
    pressEnter()
    expect(dispatchPickerCommand).toHaveBeenCalledWith(compact)
    expect(completePickerItem).toHaveBeenCalledTimes(1)
  })
})
