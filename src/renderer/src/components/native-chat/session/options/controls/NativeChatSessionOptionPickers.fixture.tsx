import { useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'

const harnessSwitch: NativeChatHarnessSwitchControl = {
  activeAgent: 'goose',
  selectedAgent: 'goose',
  pendingSwitch: null,
  switching: false,
  entries: [],
  switchTo: async () => true
}

function GooseOptions({ switcher, hasProvider }: { switcher: boolean; hasProvider: boolean }) {
  const [provider, setProvider] = useState('anthropic')
  const model = provider === 'anthropic' ? 'Sonnet' : 'Flash'
  const snapshot: SessionOptionDescriptor[] = [
    {
      id: 'model',
      label: 'Model',
      category: 'model',
      settable: true,
      valueSource: 'reported',
      transport: 'agent-session',
      kind: { type: 'select', currentValue: model, choices: [{ value: model, label: model }] }
    }
  ]
  if (hasProvider) {
    snapshot.push({
      id: 'modelProvider',
      label: 'Provider',
      category: 'model_config',
      settable: true,
      valueSource: 'reported',
      transport: 'agent-session',
      kind: {
        type: 'select',
        currentValue: provider,
        choices: [
          { value: 'anthropic', label: 'Anthropic' },
          { value: 'google', label: 'Google' }
        ]
      }
    })
  }
  return (
    <NativeChatSessionOptionPickers
      defaultOpen
      agent="goose"
      isWorking={false}
      snapshot={snapshot}
      harnessSwitch={switcher ? harnessSwitch : null}
      surface={{
        getSnapshot: () => snapshot,
        subscribe: () => () => {},
        setOption: async (id, value) => {
          if (id === 'modelProvider' && value === 'google') {
            setProvider(value)
          }
          return { snapshot }
        },
        invokeAction: async () => ({ snapshot })
      }}
    />
  )
}

const providerTrigger = () =>
  document.querySelector<HTMLElement>('[role="combobox"][aria-label="Provider"]')

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

async function selectGoogle() {
  const trigger = providerTrigger()
  if (!trigger) {
    throw new Error('The Goose provider selector is missing from the open menu.')
  }
  trigger.focus()
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await nextPaint()
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent?.trim() === 'Google'
  )
  if (!option) {
    throw new Error('The Goose provider menu does not offer Google.')
  }
  option.focus()
  option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await nextPaint()
  if (providerTrigger()?.textContent?.trim() !== 'Google') {
    throw new Error('Selecting Google did not update the session provider.')
  }
}

export const switcher = defineFixture({
  width: 640,
  render: () => <GooseOptions switcher hasProvider />,
  interact: selectGoogle
})

export const standalone = defineFixture({
  width: 640,
  render: () => <GooseOptions switcher={false} hasProvider />,
  interact: selectGoogle
})

export const noProvider = defineFixture({
  width: 640,
  render: () => <GooseOptions switcher hasProvider={false} />,
  interact: () => {
    if (providerTrigger() || !document.querySelector('[data-agent-launch-setup]')) {
      throw new Error('An open Goose model menu without provider options must omit the selector.')
    }
  }
})
