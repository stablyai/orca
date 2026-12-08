import type { MobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { ListRow } from '../../../ui/components/ListRow'
import { SheetField } from '../../../ui/components/sheet-form'
import { Text } from '../../../ui/components/Text'
import { TextField } from '../../../ui/components/TextField'
import { View } from '../../../ui/primitives'

type Props = {
  composer: MobileComposerSource
  selectedRepoIsGit: boolean
}

// Show editable Name after source pill; branch override/reuse follow desktop’s advanced composer fields.
export function SmartWorkspaceAdvancedFields({ composer, selectedRepoIsGit }: Props) {
  const t = useMobileTranslation()
  const selection = composer.smartNameSelection
  const showBranchOverride = selectedRepoIsGit && (!selection || selection.kind === 'branch')
  const reuseTitle = t('workspace.branchChoice.existing', 'Existing branch')
  return (
    <>
      {selection ? (
        <TextField
          label={t('components.smartWorkspaceAdvancedFields.name', 'Name')}
          value={composer.name}
          onChangeText={composer.setName}
          placeholder={t('components.smartWorkspaceAdvancedFields.workspaceName', 'Workspace name')}
          autoCapitalize="none"
          autoCorrect={false}
        />
      ) : null}

      {showBranchOverride && !composer.reuseEligibleBranch ? (
        <TextField
          label={t('components.smartWorkspaceAdvancedFields.branchName', 'Branch name')}
          value={composer.branchNameOverride ?? ''}
          onChangeText={composer.handleBranchNameOverrideChange}
          placeholder={t(
            'components.smartWorkspaceAdvancedFields.derivedFromName',
            'Derived from name'
          )}
          autoCapitalize="none"
          autoCorrect={false}
        />
      ) : null}

      {composer.reuseEligibleBranch ? (
        <SheetField label={t('workspace.branchChoice.title', 'Branch for this worktree')}>
          <View className="overflow-hidden rounded-lg bg-card">
            <ListRow
              title={reuseTitle}
              subtitle={composer.reuseEligibleBranch}
              toggle={{
                value: composer.reuseSelectedBranch,
                onValueChange: composer.setReuseSelectedBranch,
                accessibilityLabel: reuseTitle
              }}
            />
          </View>
          {composer.reuseSelectedBranch ? (
            <Text variant="footnote" tone="muted" className="px-4">
              {t('workspace.branchChoice.existingHint', 'New commits go on this branch.')}
            </Text>
          ) : (
            <>
              <Text variant="footnote" tone="muted" className="px-4">
                {t('workspace.branchChoice.newHint', 'Create a new local branch')}
              </Text>
              <TextField
                label={t('workspace.branchChoice.newName', 'New branch name')}
                className="pt-2"
                // Turning reuse off mounts this field, so it takes focus straight away.
                autoFocus
                value={composer.branchNameOverride ?? ''}
                onChangeText={composer.handleBranchNameOverrideChange}
                placeholder={t('workspace.branchChoice.automaticName', 'Automatic name')}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </>
          )}
        </SheetField>
      ) : null}
    </>
  )
}
