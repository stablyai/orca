import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DshProfilePatchEditor } from './DshProfilePatchEditor'

export const configured = defineFixture({
  width: 560,
  render: () => (
    <DshProfilePatchEditor
      argsText="--profile web --patch ~/.dsh/providers.yml --patch ./extra-overlay.yml"
      onApplyArgs={() => {}}
    />
  )
})

export const defaultEmpty = defineFixture({
  width: 560,
  render: () => <DshProfilePatchEditor argsText="" onApplyArgs={() => {}} />
})
