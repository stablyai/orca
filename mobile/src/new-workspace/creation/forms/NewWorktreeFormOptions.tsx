import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { TextField } from '../../../components/composer-input/TextField'
import { newWorktreeFormStylesSheet } from './new-worktree-form-styles'
import type { SetupRunPolicy } from './new-worktree-modal-types'
import { NewWorkspaceSetupScriptField } from './NewWorkspaceSetupScriptField'
import { SmartWorkspaceAdvancedFields } from './SmartWorkspaceAdvancedFields'
import { useThemedStyles } from '../../../theme/themed-styles'

type SetupDecision = Exclude<WorkspaceCreateSetupDecision, 'inherit'>

export type NewWorktreeOptionFieldsProps = {
  composer: ReturnType<typeof useMobileComposerSource>
  selectedRepoIsGit: boolean
  note: string
  setupCommand: string | null
  setupSource: string | null
  setupRunPolicy: SetupRunPolicy
  setupDecisionChoice: SetupDecision | null
  runSetup: boolean
  waitForSetup: boolean | null
  onNoteChange: (note: string) => void
  onSetupDecisionChange: (decision: SetupDecision) => void
  onRunSetupChange: (run: boolean) => void
  onWaitForSetupChange: (wait: boolean) => void
}

/** Name and branch overrides, a note, and the setup script. */
export function NewWorktreeOptionFields({
  takesNote,
  ...props
}: NewWorktreeOptionFieldsProps & { takesNote: boolean }) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.options}>
      <SmartWorkspaceAdvancedFields
        composer={props.composer}
        selectedRepoIsGit={props.selectedRepoIsGit}
      />
      {takesNote ? (
        <View>
          <Text style={styles.fieldLabel}>{t('components.newWorktreeFormSheet.note', 'Note')}</Text>
          <TextField
            value={props.note}
            onChangeText={props.onNoteChange}
            placeholder={t('components.newWorktreeFormSheet.notePlaceholder', 'Write a note')}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      ) : null}
      {props.setupCommand ? (
        <NewWorkspaceSetupScriptField
          command={props.setupCommand}
          source={props.setupSource}
          runPolicy={props.setupRunPolicy}
          decision={props.setupDecisionChoice}
          runSetup={props.runSetup}
          onDecisionChange={props.onSetupDecisionChange}
          onRunSetupChange={props.onRunSetupChange}
          waitForSetup={props.waitForSetup}
          onWaitForSetupChange={props.onWaitForSetupChange}
        />
      ) : null}
    </View>
  )
}
