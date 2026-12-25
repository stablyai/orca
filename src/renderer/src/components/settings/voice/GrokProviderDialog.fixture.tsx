import { defineFixture } from '../../../component-fixtures/component-fixture'
import { GrokProviderDialog } from './GrokProviderDialog'

export const setUp = defineFixture({
  width: 760,
  setup: () => {
    window.api.speech.getGrokProvider = () => Promise.resolve(null)
  },
  render: () => <GrokProviderDialog open onOpenChange={() => {}} onSaved={() => {}} />
})
