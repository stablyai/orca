import { defineFixture } from '../../component-fixtures/component-fixture'
import { AutomaticAccountSwitchingCard } from './AutomaticAccountSwitchingCard'

const clickEnable = async (frame: HTMLElement): Promise<void> => {
  const enable = [...frame.querySelectorAll('button')].find((b) => b.textContent === 'Enable')
  enable?.click()
  await new Promise((resolve) => setTimeout(resolve, 50))
}

export const prompt = defineFixture({
  width: 360,
  render: () => <AutomaticAccountSwitchingCard onClose={() => {}} />
})

export const busy = defineFixture({
  width: 360,
  store: { updateSettingsOrThrow: () => new Promise<void>(() => {}) },
  render: () => <AutomaticAccountSwitchingCard onClose={() => {}} />,
  interact: clickEnable
})

export const done = defineFixture({
  width: 360,
  store: { updateSettingsOrThrow: async () => {} },
  render: () => <AutomaticAccountSwitchingCard onClose={() => {}} />,
  interact: clickEnable
})
