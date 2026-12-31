import { Text, View } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { useJustUncovered } from '../../components/bottom-drawer/second-tap-guard'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { newWorktreeFormStylesSheet } from '../creation/forms/new-worktree-form-styles'
import {
  NewWorktreeOptionFields,
  type NewWorktreeOptionFieldsProps
} from '../creation/forms/NewWorktreeFormOptions'
import { WorkspaceRepoPicker, type useWorkspaceRepos } from '../creation/forms/WorkspaceRepoPicker'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SmartWorkspaceSourceField } from '../source-selection/presentation/SmartWorkspaceSourceField'

/** Everything a new workspace can be told, one tap from the box, with its own Create. */
export function LauncherDetailsSheet(props: {
  visible: boolean
  interactive: boolean
  /** A project group's workspace takes a name and nothing else. */
  namesOnly: boolean
  options: NewWorktreeOptionFieldsProps
  repoSelection: ReturnType<typeof useWorkspaceRepos>
  sourceDisabled: boolean
  onOpenSource: () => void
  onClearSource: () => void
  onOpenExternalUrl: (url: string) => void
  submit: { label: string; enabled: boolean; busy: boolean; onPress: () => void }
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const justUncovered = useJustUncovered(!props.interactive)
  const { options, repoSelection, submit } = props
  const showsRepos = repoSelection.available || repoSelection.rows.length > 0
  return (
    <BottomDrawer
      visible={props.visible}
      interactive={props.interactive}
      onClose={props.onClose}
      dismissible={!submit.busy && !justUncovered}
      zIndex={1050}
    >
      <View style={styles.header}>
        <SheetHeader
          title={t('newWorkspace.launcher.details', 'Workspace settings')}
          leading={{
            label: t('common.done', 'Done'),
            symbol: 'close',
            onPress: props.onClose,
            disabled: submit.busy
          }}
          trailing={{
            label: submit.label,
            symbol: 'check',
            onPress: submit.onPress,
            disabled: !submit.enabled,
            busy: submit.busy
          }}
        />
      </View>
      {showsRepos ? (
        <ListGroup>
          <WorkspaceRepoPicker
            disabled={submit.busy}
            key={repoSelection.scope}
            selection={repoSelection}
          />
        </ListGroup>
      ) : null}
      {!options.selectedRepoIsGit ? null : options.composer.smartNameSelection === null ? (
        <ListGroup style={showsRepos && styles.field}>
          <ListRow
            key="source"
            title={t('components.newWorktreeFormSheet.startFrom', 'Start from')}
            value={t('newWorkspace.launcher.defaultBranch', 'Default branch')}
            picker
            disabled={props.sourceDisabled}
            onPress={props.onOpenSource}
          />
        </ListGroup>
      ) : (
        <SmartWorkspaceSourceField
          composer={options.composer}
          label={t('components.newWorktreeFormSheet.startFrom', 'Start from')}
          onClear={props.onClearSource}
          onOpenExternalUrl={props.onOpenExternalUrl}
        />
      )}
      {options.composer.forkPushWarning ? (
        <Text style={styles.notice}>{options.composer.forkPushWarning}</Text>
      ) : null}
      <View style={styles.field}>
        <NewWorktreeOptionFields {...options} takesNote={!props.namesOnly} />
      </View>
    </BottomDrawer>
  )
}
