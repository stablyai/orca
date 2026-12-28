import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PluginDeclarativeCombobox } from './PluginDeclarativeCombobox'

const emit = (): void => {}

const options = [
  { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', description: 'Anthropic' },
  { value: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Google' },
  { value: 'openai/gpt-5', label: 'GPT-5', description: 'OpenAI', disabled: true }
]

/** Polls the page for `what` instead of sleeping a fixed time. */
function waitFor(
  frame: HTMLElement,
  what: string,
  ready: (document: Document) => unknown
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const started = Date.now()
    const tick = (): void => {
      if (ready(frame.ownerDocument)) {
        resolve()
      } else if (Date.now() - started > 2000) {
        reject(new Error(`Combobox fixture: ${what} never appeared`))
      } else {
        setTimeout(tick, 16)
      }
    }
    tick()
  })
}

/** Clicks the trigger and waits for the portaled list. */
async function openCombobox(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
  await waitFor(frame, 'the option list', (document) => document.querySelector('[cmdk-item]'))
}

/** Opens the list and types a query that matches nothing, to show the empty state. */
async function searchNothing(frame: HTMLElement): Promise<void> {
  await openCombobox(frame)
  const input = frame.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')
  if (!input) {
    throw new Error('Combobox fixture: the search field never appeared')
  }
  // Why: React tracks the previous value it set, so write through the native setter.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'zzz')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(frame, 'the empty state', (document) => document.querySelector('[cmdk-empty]'))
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

export const empty = defineFixture({
  width: 360,
  render: renderCombobox,
  interact: searchNothing
})
