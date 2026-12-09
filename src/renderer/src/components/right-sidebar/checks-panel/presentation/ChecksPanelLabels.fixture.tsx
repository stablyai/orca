import { defineFixture } from '@/component-fixtures/component-fixture'
import { ChecksPanelLabels } from './ChecksPanelLabels'

const labels = Array.from({ length: 100 }, (_, index) => ({
  name: `label-${index + 1}`,
  color: index % 2 ? '0075ca' : '008672'
}))

export const crowded = defineFixture({
  width: 220,
  render: () => <ChecksPanelLabels labels={labels} />
})
export const expanded = defineFixture({
  ...crowded,
  interact: (frame) => frame.querySelector('button')?.click()
})
