import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PluginDeclarativeCombobox } from './PluginDeclarativeCombobox'

const emit = (): void => {}

const options = [
  { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', description: 'Anthropic' },
  { value: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Google' },
  { value: 'openai/gpt-5', label: 'GPT-5', description: 'OpenAI', disabled: true }
]

/** Clicks the trigger and waits for the portaled list, so a shot never depends on a fixed delay. */
function openCombobox(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
  const { ownerDocument } = frame
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = (): void => {
      if (ownerDocument.querySelector('[cmdk-item]')) {
        resolve()
      } else if (Date.now() - started > 2000) {
        reject(new Error('Combobox fixture: the option list never appeared'))
      } else {
        setTimeout(tick, 16)
      }
    }
    tick()
  })
}

function renderCombobox() {
  return (
    <PluginDeclarativeCombobox
      props={{
        label: 'Model',
        placeholder: 'Pick a model…',
        options,
        defaultValue: 'anthropic/claude-sonnet-4'
      }}
      emit={emit}
    />
  )
}

export const closed = defineFixture({ width: 360, render: renderCombobox })

export const open = defineFixture({
  width: 360,
  render: renderCombobox,
  interact: openCombobox
})

const manyOptions = Array.from({ length: 300 }, (_, index) => ({
  value: `provider-${index}/model-${index}`,
  label: `Model ${index}`,
  description: `Provider ${index % 10}`
}))

export const manyOptionsList = defineFixture({
  width: 360,
  render: () => (
    <PluginDeclarativeCombobox
      props={{
        label: 'Model',
        placeholder: 'Pick a model…',
        options: manyOptions,
        defaultValue: 'provider-7/model-7'
      }}
      emit={emit}
    />
  ),
  interact: openCombobox
})
