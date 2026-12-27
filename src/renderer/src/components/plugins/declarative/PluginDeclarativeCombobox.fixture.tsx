import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PluginDeclarativeCombobox } from './PluginDeclarativeCombobox'

const emit = (): void => {}

const options = [
  { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', description: 'Anthropic' },
  { value: 'openai/gpt-5', label: 'GPT-5', description: 'OpenAI' },
  { value: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Google' }
]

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
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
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
  )
})
