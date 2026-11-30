import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AgentChoiceMenu } from './AgentChoiceMenu'

/** One Pi model name served by three providers, which is what Pi's catalog lists. */
const catalog = [
  { provider: 'DeepSeek 账号', id: 'deepseek-v4.1-flash-1017' },
  { provider: 'DeepSeek', id: 'deepseek-v4.1-flash-1017' },
  { provider: 'bailian', id: 'deepseek-v4.1-flash-1017' }
]

function menu(grouped: boolean) {
  return (
    <div className="w-80 p-2">
      <AgentChoiceMenu
        label="Model"
        row
        value="bailian/deepseek-v4.1-flash-1017"
        choices={catalog.map((model) => ({
          value: `${model.provider}/${model.id}`,
          label: 'DeepSeek-V4.1-Flash',
          ...(grouped ? { group: model.provider } : {})
        }))}
        onChange={() => {}}
      />
    </div>
  )
}

// Radix opens a dropdown on pointerdown, not on click.
const open = async (frame: HTMLElement) => {
  frame
    .querySelector('button')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }))
  await new Promise((resolve) => setTimeout(resolve, 250))
}

/** A catalog without provider groups: all three rows read the same. */
export const sameModelNames = defineFixture({
  width: 360,
  render: () => menu(false),
  interact: open
})

/** The same catalog grouped by provider. */
export const groupedByProvider = defineFixture({
  width: 360,
  render: () => menu(true),
  interact: open
})
