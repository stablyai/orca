import type { AddProjectFlow } from '../../../project-admission/use-add-project-flow'
import {
  AddProjectView,
  addProjectViewBusy,
  addProjectViewFills
} from '../../../project-admission/AddProjectView'
import { Text, View } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { WorkspaceSshGate } from '../workspace-ssh-gate'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { MobileLoadErrorState, MobileStateView } from '../../../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import {
  LIST_LEADING_INSET,
  ListGroup,
  SectionHeader,
  ListRow
} from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import type { NewWorktreeAgentOption } from '../runtime/new-worktree-agent-selection'
import { newWorktreeFormStylesSheet } from './new-worktree-form-styles'
import type { SetupRunPolicy } from './new-worktree-modal-types'
import { NewWorktreeFormOptions } from './NewWorktreeFormOptions'
import { NewWorktreeProjectTargetFields } from './NewWorktreeProjectTargetFields'
import { NewWorkspaceSshConnectionField } from './NewWorkspaceSshConnectionField'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import { SmartWorkspaceSourceField } from '../../source-selection/presentation/SmartWorkspaceSourceField'
import { useThemedStyles } from '../../../theme/themed-styles'
import { HostUpdateNotice } from '../../../host-update-notice/HostUpdateNotice'
import { BRANCH_CHOICE_NEEDS_NEWER_HOST } from '../worktree-create-retry'
import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { AddProjectChoices, type AddProjectWay } from '../../../project-admission/AddProjectChoices'
import { MobileSegmentedControl } from '../../../components/controls/MobileSegmentedControl'
import type { NewTabAgentSurfaceChoice } from '../../../session/agent-launch/use-mobile-agent-surface-choice'

type Composer = ReturnType<typeof useMobileComposerSource>
type Selection = { label: string; detail?: string }

export function NewWorktreeFormSheet(props: {
  visible: boolean
  interactive: boolean
  loading: boolean
  hasRepos: boolean
  loadError: string | null
  onRetryLoad: () => void
  /** Add project, shown in this drawer in place of the form (one drawer, never a sheet over it). */
  addFlow: AddProjectFlow<undefined> | null
  /** Set when this computer takes new projects from the phone: the empty state offers the ways. */
  onAddProject: ((way: AddProjectWay) => void) | null
  project: Selection | null
  runTarget: (Selection & { hostId: string }) | null
  projectBadgeColor: string | null
  selectedRepoIsGit: boolean
  selectedRepoConnectionId: string | null
  selectedRepoName: string
  sshGate: WorkspaceSshGate
  composer: Composer
  selectedAgent: NewWorktreeAgentOption
  /** New tab's Chat or CLI switch, for an agent this host can start as a chat. */
  surfaceChoice: NewTabAgentSurfaceChoice | null
  showAdvanced: boolean
  note: string
  setupCommand: string | null
  setupSource: string | null
  setupRunPolicy: SetupRunPolicy
  setupDecisionChoice: Exclude<WorkspaceCreateSetupDecision, 'inherit'> | null
  runSetup: boolean
  waitForSetup: boolean | null
  error: string
  creating: boolean
  canCreate: boolean
  /** False for a group's workspace, which takes no branch, note or repo setup. */
  optionsAvailable: boolean
  onClose: () => void
  onOpenExternalUrl: (url: string) => void
  onOpenProject: () => void
  /** Absent while a project group is picked: the group fixes where it runs. */
  onOpenRunTarget: (() => void) | undefined
  onOpenSource: () => void
  onClearError: () => void
  onConnect: () => void
  onOpenAgent: () => void
  onShowAdvancedChange: (show: boolean) => void
  onNoteChange: (note: string) => void
  onSetupDecisionChange: (decision: Exclude<WorkspaceCreateSetupDecision, 'inherit'>) => void
  onRunSetupChange: (run: boolean) => void
  onWaitForSetupChange: (wait: boolean) => void
  onCreate: () => void
}) {
  const fills = props.addFlow !== null && addProjectViewFills(props.addFlow.page)
  return (
    <BottomDrawer
      visible={props.visible}
      interactive={props.interactive}
      onClose={props.onClose}
      dismissible={!(props.addFlow && addProjectViewBusy(props.addFlow))}
      // The folder browser fills the drawer, as bot import's does.
      fillAvailable={fills}
      contentScrollable={!fills}
      dragContentToDismiss={!fills}
    >
      {props.addFlow ? (
        <AddProjectView flow={props.addFlow} />
      ) : (
        <NewWorktreeFormContent {...props} />
      )}
    </BottomDrawer>
  )
}

function NewWorktreeFormContent(props: Parameters<typeof NewWorktreeFormSheet>[0]) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const t = useMobileTranslation()
  const gated = props.sshGate.requiresConnection
  // One name with the + that opens it; the project row says whether it makes a worktree.
  const title = t('components.newWorktreeFormSheet.newWorkspace', 'New workspace')
  const agentLabel = gated
    ? t('components.newWorktreeFormSheet.connectTargetFirst', 'Connect target first')
    : props.selectedAgent.label
  return (
    <>
      <View style={styles.header}>
        <SheetHeader
          title={title}
          leading={{
            label: t('common.cancel', 'Cancel'),
            onPress: props.onClose,
            disabled: props.creating
          }}
        />
      </View>

      {props.loading ? (
        <View style={styles.formPlaceholder}>
          <MobileStateView
            loading
            title={t('components.newWorktreeFormSheet.loadingProjects', 'Loading projects…')}
          />
        </View>
      ) : props.loadError !== null ? (
        <View style={styles.formPlaceholder}>
          <MobileLoadErrorState error={props.loadError} onRetry={props.onRetryLoad} />
        </View>
      ) : !props.hasRepos ? (
        props.onAddProject ? (
          <MobileStateView
            icon={FolderGit2}
            title={t('components.newWorktreeFormSheet.noProjectsYet', 'No projects yet')}
          >
            <AddProjectChoices onPick={props.onAddProject} />
          </MobileStateView>
        ) : (
          <MobileStateView
            icon={FolderGit2}
            title={t('components.newWorktreeFormSheet.noProjectsFound', 'No projects found')}
          />
        )
      ) : (
        <>
          <NewWorktreeProjectTargetFields
            project={props.project}
            runTarget={props.runTarget}
            projectBadgeColor={props.projectBadgeColor}
            onOpenProject={props.onOpenProject}
            onOpenRunTarget={props.onOpenRunTarget}
          />

          {props.selectedRepoConnectionId ? (
            <NewWorkspaceSshConnectionField
              repoName={props.selectedRepoName}
              sshGate={props.sshGate}
              onConnect={props.onConnect}
            />
          ) : null}

          <SmartWorkspaceSourceField
            composer={props.composer}
            label={
              props.selectedRepoIsGit
                ? t('components.newWorktreeFormSheet.startFrom', 'Start from')
                : t('components.newWorktreeFormSheet.workspaceName', 'Workspace name')
            }
            disabled={gated}
            interactive={props.interactive}
            onOpenExternalUrl={props.onOpenExternalUrl}
            onBeforeOpen={props.onClearError}
            onOpenDrawer={props.onOpenSource}
          />

          {props.composer.forkPushWarning ? (
            <Text style={styles.notice}>{props.composer.forkPushWarning}</Text>
          ) : null}

          <SectionHeader title={t('components.newWorktreeFormSheet.agent', 'Agent')} />
          <ListGroup separatorInset={LIST_LEADING_INSET}>
            <ListRow
              key="agent"
              title={agentLabel}
              leading={<MobileAgentIcon agentId={props.selectedAgent.id} size={20} />}
              picker
              disabled={gated}
              onPress={props.onOpenAgent}
              accessibilityLabel={`${t('components.newWorktreeFormSheet.agent', 'Agent')}, ${agentLabel}`}
            />
          </ListGroup>
          {/* A group's create and a work item's terminal-only create don't take the pick. */}
          {props.surfaceChoice &&
          !gated &&
          props.optionsAvailable &&
          props.composer.createSelection?.kind !== 'work-item' ? (
            <MobileSegmentedControl
              segments={[
                { value: 'chat', label: t('session.sheets.chat', 'Chat') },
                { value: 'terminal', label: t('session.sheets.cli', 'CLI') }
              ]}
              selected={props.surfaceChoice.selected}
              onSelect={props.surfaceChoice.onSelect}
              fill
              onSheet
              testIDPrefix="new-workspace-agent-surface-"
              style={styles.field}
            />
          ) : null}

          {props.optionsAvailable ? (
            <NewWorktreeFormOptions
              expanded={props.showAdvanced}
              composer={props.composer}
              selectedRepoIsGit={props.selectedRepoIsGit}
              note={props.note}
              setupCommand={props.setupCommand}
              setupSource={props.setupSource}
              setupRunPolicy={props.setupRunPolicy}
              setupDecisionChoice={props.setupDecisionChoice}
              runSetup={props.runSetup}
              waitForSetup={props.waitForSetup}
              onExpandedChange={props.onShowAdvancedChange}
              onNoteChange={props.onNoteChange}
              onSetupDecisionChange={props.onSetupDecisionChange}
              onRunSetupChange={props.onRunSetupChange}
              onWaitForSetupChange={props.onWaitForSetupChange}
            />
          ) : null}

          {props.error === BRANCH_CHOICE_NEEDS_NEWER_HOST ? (
            <ListGroup>
              <HostUpdateNotice
                variant="row"
                feature={t(
                  'components.newWorktreeFormSheet.branchChoiceNeedsNewerOrca',
                  'Choosing a branch needs a newer version.'
                )}
                {...(props.runTarget &&
                parseExecutionHostId(props.runTarget.hostId)?.kind === 'runtime'
                  ? { serverName: props.runTarget.label }
                  : {})}
              />
            </ListGroup>
          ) : props.error ? (
            <Text style={styles.error}>{props.error}</Text>
          ) : null}
          <View style={styles.footer}>
            <SheetPrimaryButton
              label={
                gated
                  ? t('components.newWorktreeFormSheet.connectTarget', 'Connect target')
                  : t('components.newWorktreeFormSheet.create', 'Create')
              }
              busy={props.creating}
              disabled={!props.canCreate}
              onPress={props.onCreate}
            />
          </View>
        </>
      )}
    </>
  )
}
