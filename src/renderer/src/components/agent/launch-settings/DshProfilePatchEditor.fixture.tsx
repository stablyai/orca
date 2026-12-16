import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DshProfilePatchEditor } from './DshProfilePatchEditor'

export const configured = defineFixture({
  width: 560,
  render: () => (
    <DshProfilePatchEditor
      argsText="--profile web --patch ~/.dsh/providers.yml --patch ./extra-overlay.yml"
      onSaveArgs={() => {}}
    />
  )
})

export const defaultEmpty = defineFixture({
  width: 560,
  render: () => <DshProfilePatchEditor argsText="" onSaveArgs={() => {}} />
})
