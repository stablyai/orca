// Skills › Manage installs › a wipe/install failure that quotes a long path.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SkillInstallManagementStatus } from './SkillInstallManagementStatus'

const LONG_ERROR =
  'Install failed for orca_cli_orchestration_and_worktree_handoff_bundle_2026_12_13_digest_0123456789abcdef0123456789abcdef'

export const failed = defineFixture({
  width: 320,
  render: () => (
    <SkillInstallManagementStatus
      resultLabel={null}
      progressLabel={null}
      error={LONG_ERROR}
      notice={null}
    />
  )
})
