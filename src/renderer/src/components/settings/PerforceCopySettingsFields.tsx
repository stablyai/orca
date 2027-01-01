import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_PERFORCE_SETTINGS,
  type PerforceSettings
} from '../../../../shared/perforce/perforce-settings'
import { PerforceCopyRequirement } from '../perforce-copies/PerforceCopyRequirement'
import {
  NumberField,
  SettingsRow,
  SettingsSubsectionHeader,
  SettingsSwitchRow
} from './form-controls/SettingsFormControls'
import { TemplateField } from './perforce-settings-inputs'

/** Settings > Perforce > Workspace Copies: what a copy leaves out and the free-space floor. */
export function PerforceCopySettingsFields({
  perforce,
  update
}: {
  perforce: PerforceSettings
  update: (patch: Partial<PerforceSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div>
      <div className="space-y-2 pt-4 pb-2">
        <SettingsSubsectionHeader
          title={t('perforce.settings.workspace-copies.title', 'Workspace Copies')}
        />
        <PerforceCopyRequirement />
      </div>
      <NumberField
        label={t('perforce.copies.minFreeSpace', 'Minimum free space')}
        description={t(
          'perforce.copies.minFreeSpaceDescription',
          'Refuse to make a copy when the drive has less free space than this. A new copy takes about 1 GB, but opening it in Unity writes several GB more.'
        )}
        value={perforce.copyMinFreeSpaceGb}
        defaultValue={DEFAULT_PERFORCE_SETTINGS.copyMinFreeSpaceGb}
        min={0}
        max={4096}
        integer
        suffix="GB"
        onChange={(copyMinFreeSpaceGb) => update({ copyMinFreeSpaceGb })}
      />
      <SettingsSwitchRow
        label={t('perforce.copies.skipPackageCache', "Leave out Unity's package cache")}
        description={t(
          'perforce.copies.skipPackageCacheDescription',
          "Skips each Unity project's Library/PackageCache; Unity refills it on first open. Where copies are clones, copying it is cheaper and opens faster, so this is off by default."
        )}
        checked={perforce.copySkipPackageCache}
        onChange={() => update({ copySkipPackageCache: !perforce.copySkipPackageCache })}
      />
      <SettingsRow
        alignTop
        label={t('perforce.copies.excludedFolders', 'Folders to leave out')}
        description={t(
          'perforce.copies.excludedFoldersDescription',
          'Workspace-relative folders a copy does not take, one per line (for example a tool’s local state folder). Files Perforce tracks in them come back from the depot.'
        )}
        control={
          <TemplateField
            value={perforce.copyExcludedFolders}
            ariaLabel={t('perforce.copies.excludedFoldersAria', 'Folders to leave out of copies')}
            placeholder={t('perforce.copies.excludedFoldersPlaceholder', '.cache')}
            onCommit={(copyExcludedFolders) => update({ copyExcludedFolders })}
          />
        }
      />
    </div>
  )
}
