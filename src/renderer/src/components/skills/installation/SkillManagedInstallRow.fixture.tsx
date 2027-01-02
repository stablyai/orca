// Skills › Manage installs › rows whose WSL distro wasn't running, so nothing was checked.
import type { ManagedSkillInstall } from '#shared/skills/installation/skill-install-contract'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SkillManagedInstallRow } from './SkillManagedInstallRow'
import { groupManagedSkillInstalls } from './skill-managed-install-groups'

function install(name: string, unchecked?: ManagedSkillInstall['unchecked']): ManagedSkillInstall {
  return {
    name,
    packageId: name,
    versionId: 'version-1',
    packageDigest: '0'.repeat(64),
    scope: 'global',
    destinationIdentity: 'global:runtime:wsl:Ubuntu',
    destination: { scope: 'global', executionTarget: { kind: 'wsl', distro: 'Ubuntu' } },
    installedAt: '2026-12-01T12:00:00.000Z',
    state: 'unchanged',
    unchecked
  }
}

const noop = (): void => {}

export const uncheckedDistro = defineFixture({
  width: 560,
  render: () => (
    <ul className="divide-y divide-border rounded-md border border-border">
      {groupManagedSkillInstalls([
        install('release-notes', { distro: 'Ubuntu', stopped: true }),
        install('code-review', { distro: 'Ubuntu', stopped: false }),
        install('changelog')
      ]).map((group) => (
        <SkillManagedInstallRow
          key={group.key}
          group={group}
          open={false}
          details={null}
          versionId=""
          busy={false}
          mutating={false}
          confirmRemove={false}
          installActive={false}
          editedWarning={false}
          bundleResult={null}
          result={null}
          onOpenChange={noop}
          onVersionChange={noop}
          onInstall={noop}
          onCancelInstall={noop}
          onSendToMachine={noop}
          onRemove={noop}
        />
      ))}
    </ul>
  )
})
