import type { AddProjectFlow } from '../../../project-admission/use-add-project-flow'
import {
  AddProjectView,
  addProjectViewBusy,
  addProjectViewFills
} from '../../../project-admission/AddProjectView'
import { FolderGit2 } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { WorkspaceSshGate } from '../workspace-ssh-gate'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { MobileLoadErrorState, MobileStateView } from '../../../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { ListGroup } from '../../../components/list/ListGroup'
import { Button } from '../../../ui/components/Button'
import { EmptyState } from '../../../ui/components/EmptyState'
import { SheetField, SheetForm } from '../../../ui/components/sheet-form'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'
import type { NewWorktreeAgentOption } from '../runtime/new-worktree-agent-selection'
import type { SetupRunPolicy } from './new-worktree-modal-types'
import { NewWorkspaceSelectField } from './NewWorkspaceSelectField'
import { NewWorktreeFormOptions } from './NewWorktreeFormOptions'
import { NewWorktreeProjectTargetFields } from './NewWorktreeProjectTargetFields'
import { NewWorkspaceSshConnectionField } from './NewWorkspaceSshConnectionField'
import { SmartWorkspaceSourceField } from '../../source-selection/presentation/SmartWorkspaceSourceField'
import { HostUpdateNotice } from '../../../host-update-notice/HostUpdateNotice'
import { BRANCH_CHOICE_NEEDS_NEWER_HOST } from '../worktree-create-retry'
import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { AddProjectChoices, type AddProjectWay } from '../../../project-admission/AddProjectChoices'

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
  const t = useMobileTranslation()
  const gated = props.sshGate.requiresConnection
  // One name with the + that opens it; the project row says whether it makes a worktree.
  const title = t('components.newWorktreeFormSheet.newWorkspace', 'New workspace')
  const agentTitle = t('components.newWorktreeFormSheet.agent', 'Agent')
  const agentLabel = gated
    ? t('components.newWorktreeFormSheet.connectTargetFirst', 'Connect target first')
    : props.selectedAgent.label
  // The drawer insets its content 16; Paper's header and form carry their own.
  return (
    <View className="-mx-4">
      {/* Create stays at the bottom, where the form has always put it. */}
      <SheetHeader
        kind="form"
        title={title}
        cancel={{
          label: t('common.cancel', 'Cancel'),
          onPress: props.onClose,
          disabled: props.creating
        }}
      />

      {props.loading ? (
        // About the loaded form's height, so the sheet slides up once instead of growing when projects arrive.
        <View className="min-h-[440px]">
          <MobileStateView
            loading
            title={t('components.newWorktreeFormSheet.loadingProjects', 'Loading projects…')}
          />
        </View>
      ) : props.loadError !== null ? (
        <View className="min-h-[440px]">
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
          <EmptyState
            icon={FolderGit2}
            title={t('components.newWorktreeFormSheet.noProjectsFound', 'No projects found')}
            className="py-8"
          />
        )
      ) : (
        <SheetForm>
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

          <SheetField label={agentTitle}>
            <NewWorkspaceSelectField
              value={agentLabel}
              leading={<MobileAgentIcon agentId={props.selectedAgent.id} size={20} />}
              disabled={gated}
              onPress={props.onOpenAgent}
              accessibilityLabel={`${agentTitle}, ${agentLabel}`}
            />
          </SheetField>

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
            // HostUpdateNotice draws a list row, so it keeps the list group it sits in.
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
            <Text variant="footnote" tone="danger">
              {props.error}
            </Text>
          ) : null}
          <Button
            size="lg"
            label={
              gated
                ? t('components.newWorktreeFormSheet.connectTarget', 'Connect target')
                : t('components.newWorktreeFormSheet.create', 'Create')
            }
            loading={props.creating}
            disabled={!props.canCreate}
            onPress={props.onCreate}
          />
        </SheetForm>
      )}
    </View>
  )
}
