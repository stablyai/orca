import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { AutoHeight } from '../../../components/motion/AutoHeight'
import { DisclosureChevron } from '../../../components/list/DisclosureChevron'
import { ChevronDownGlyph } from '../../../ui/glyphs'
import { Icon } from '../../../ui/icon'
import { View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { TextField } from '../../../ui/components/TextField'
import type { SetupRunPolicy } from './new-worktree-modal-types'
import { NewWorkspaceSelectField } from './NewWorkspaceSelectField'
import { NewWorkspaceSetupScriptField } from './NewWorkspaceSetupScriptField'
import { SmartWorkspaceAdvancedFields } from './SmartWorkspaceAdvancedFields'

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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const optionsLabel = t('components.newWorktreeFormSheet.options', 'Options')
  return (
    <View>
      <NewWorkspaceSelectField
        value={optionsLabel}
        expanded={props.expanded}
        trailing={
          <DisclosureChevron expanded={props.expanded} collapsedDeg={-90} expandedDeg={0}>
            <Icon icon={ChevronDownGlyph} size={20} color={colors.faintForeground} />
          </DisclosureChevron>
        }
        onPress={() => props.onExpandedChange(!props.expanded)}
        accessibilityLabel={optionsLabel}
      />
      <AutoHeight open={props.expanded}>
        <View className="gap-6 pt-6">
          <SmartWorkspaceAdvancedFields
            composer={props.composer}
            selectedRepoIsGit={props.selectedRepoIsGit}
          />
          <TextField
            label={t('components.newWorktreeFormSheet.note', 'Note')}
            value={props.note}
            onChangeText={props.onNoteChange}
            placeholder={t('components.newWorktreeFormSheet.notePlaceholder', 'Write a note')}
            autoCapitalize="none"
            autoCorrect={false}
          />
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
    </View>
  )
}
