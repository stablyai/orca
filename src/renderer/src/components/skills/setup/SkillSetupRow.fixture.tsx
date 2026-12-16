// Settings › Skills setup row › an install failure that quotes a long unbroken path.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SkillSetupRow } from './SkillSetupRow'

const LONG_ERROR =
  "Could not install orca-cli: ENOENT: no such file or directory, open '/home/dev/.agents/skills/orca_cli_orchestration_and_worktree_handoff_2026_12_13/install.log'"

export const failed = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-background p-4">
      <SkillSetupRow title="Orchestration" actions={null} error={LONG_ERROR} />
    </div>
  )
})
