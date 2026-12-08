import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { AutoHeight } from '../../../components/motion/AutoHeight'
import { TextField } from '../../../components/composer-input/TextField'
import { ChevronDown } from '../../../components/icons/app-icons'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { DisclosureChevron } from '../../../components/list/DisclosureChevron'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { newWorktreeFormStylesSheet } from './new-worktree-form-styles'
import type { SetupRunPolicy } from './new-worktree-modal-types'
import { NewWorkspaceSetupScriptField } from './NewWorkspaceSetupScriptField'
import { SmartWorkspaceAdvancedFields } from './SmartWorkspaceAdvancedFields'
import { useThemedStyles } from '../../../theme/themed-styles'

type SetupDecision = Exclude<WorkspaceCreateSetupDecision, 'inherit'>

/** The form's collapsed "Options": name and branch overrides, a note, and the setup script. */
export function NewWorktreeFormOptions(props: {
  expanded: boolean
  composer: ReturnType<typeof useMobileComposerSource>
  selectedRepoIsGit: boolean
  note: string
  setupCommand: string | null
  setupSource: string | null
  setupRunPolicy: SetupRunPolicy
  setupDecisionChoice: SetupDecision | null
  runSetup: boolean
  waitForSetup: boolean | null
  onExpandedChange: (expanded: boolean) => void
  onNoteChange: (note: string) => void
  onSetupDecisionChange: (decision: SetupDecision) => void
  onRunSetupChange: (run: boolean) => void
  onWaitForSetupChange: (wait: boolean) => void
}) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <>
      <ListGroup style={styles.field}>
        <ListRow
          key="options"
          title={t('components.newWorktreeFormSheet.options', 'Options')}
          expanded={props.expanded}
          accessory={
            <DisclosureChevron expanded={props.expanded} collapsedDeg={-90} expandedDeg={0}>
              <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
            </DisclosureChevron>
          }
          onPress={() => props.onExpandedChange(!props.expanded)}
        />
      </ListGroup>
      <AutoHeight open={props.expanded}>
        <View style={styles.options}>
          <SmartWorkspaceAdvancedFields
            composer={props.composer}
            selectedRepoIsGit={props.selectedRepoIsGit}
          />
          <View>
            <Text style={styles.fieldLabel}>
              {t('components.newWorktreeFormSheet.note', 'Note')}
            </Text>
            <TextField
              value={props.note}
              onChangeText={props.onNoteChange}
              placeholder={t('components.newWorktreeFormSheet.notePlaceholder', 'Write a note')}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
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
      </AutoHeight>
    </>
  )
}
