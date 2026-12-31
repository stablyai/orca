import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import {
  MobileLoadErrorState,
  MobileStateDetails,
  MobileStateView
} from '../../../components/feedback/MobileStateView'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { HostUpdateNotice } from '../../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { AddProjectChoices, type AddProjectWay } from '../../../project-admission/AddProjectChoices'
import { AddProjectView, addProjectViewBusy } from '../../../project-admission/AddProjectView'
import type { AddProjectFlow } from '../../../project-admission/use-add-project-flow'
import { useThemedStyles } from '../../../theme/themed-styles'
import type { WorkspaceSshGate } from '../workspace-ssh-gate'
import { describeCreateError, newerHostFeature } from '../create-error-words'
import { useLauncherFrame } from '../../launcher/launcher-frame'
import { LauncherMachineLabel } from '../../launcher/LauncherWhereRow'
import { useLauncherOpenHeight, WHERE_ROW_HEIGHT } from '../../launcher/use-launcher-text-lines'
import type { useLauncherDraft } from '../../launcher/use-launcher-draft'
import { useJustUncovered } from '../../../components/bottom-drawer/second-tap-guard'
import { newWorktreeFormStylesSheet } from './new-worktree-form-styles'
import { NewWorkspaceSshConnectionField } from './NewWorkspaceSshConnectionField'

export function NewWorktreeFormSheet(props: {
  visible: boolean
  interactive: boolean
  draft: Pick<ReturnType<typeof useLauncherDraft>, 'status' | 'retry' | 'notice'>
  loading: boolean
  /** Its computer is out, which the box says itself. */
  away: boolean
  hasRepos: boolean
  loadError: string | null
  onRetryLoad: () => void
  /** Null where the computer can't start without one. */
  onWithoutProject: (() => void) | null
  /** Add project, shown in this drawer in place of the form (one drawer, never a sheet over it). */
  addFlow: AddProjectFlow<undefined> | null
  /** Set when this computer takes new projects from the phone: the empty state offers the ways. */
  onAddProject: ((way: AddProjectWay) => void) | null
  /** Set while bots can be talked to without any project. */
  onMessageBot: (() => void) | null
  /** Set while the picked project's SSH computer has to be connected first. */
  ssh: { repoName: string; gate: WorkspaceSshGate; onConnect: () => void } | null
  /** The paired computer, for a notice that names it. */
  hostId: string | undefined
  runTarget: { label: string; hostId: string } | null
  notice: string | null
  error: string
  /** Leaving now would keep the sent text in the box, ready to be sent a second time. */
  sendingTask: boolean
  menuOpen: boolean
  /** Closing would drop what is being said. */
  listening: boolean
  onClose: () => void
  /** The launcher, given what belongs under its toolbar. */
  children: (below: ReactNode) => ReactNode
}) {
  const frame = useLauncherFrame()
  const justUncovered = useJustUncovered(
    props.menuOpen || !!frame?.machine?.open || !props.interactive
  )
  return (
    <BottomDrawer
      visible={props.visible}
      position={frame?.position}
      interactive={props.interactive}
      onClose={props.onClose}
      dismissible={
        !frame?.machine?.switching &&
        !props.sendingTask &&
        !props.listening &&
        !justUncovered &&
        !(props.addFlow && addProjectViewBusy(props.addFlow))
      }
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
  // The computer's label stands where the project row will.
  const openHeight = useLauncherOpenHeight() - (useLauncherFrame()?.machine ? WHERE_ROW_HEIGHT : 0)
  // A notice has a line for each send it tells of.
  const errors =
    props.error === props.draft.notice ? new Set(props.error.split('\n')) : [props.error]
  const messageBot = props.onMessageBot ? (
    <ListGroup style={styles.field}>
      <ListRow
        key="bot"
        title={t('newWorkspace.launcher.messageABot', 'Message a bot')}
        navigates
        onPress={props.onMessageBot}
      />
    </ListGroup>
  ) : null
  return (
    <>
      {props.draft.status === 'loaded' ? null : <LauncherMachineLabel />}
      {props.draft.status === 'failed' ? (
        <View style={styles.formPlaceholder}>
          <MobileStateView
            title={t('newWorkspace.launcher.draftLoadFailed', 'Couldn’t load your draft')}
            action={{ label: t('common.retry', 'Retry'), onPress: props.draft.retry }}
          />
        </View>
      ) : props.draft.status === 'loading' ? (
        <View style={{ minHeight: openHeight }}>
          <MobileStateView loading title={t('common.loading', 'Loading…')} />
        </View>
      ) : props.loading || (props.away && props.loadError !== null) ? (
        // A read the outage failed runs again once it ends.
        props.children(null)
      ) : props.loadError !== null ? (
        props.children(
          <>
            <View style={styles.formPlaceholder}>
              <MobileLoadErrorState error={props.loadError} onRetry={props.onRetryLoad} />
            </View>
            {messageBot}
          </>
        )
      ) : !props.hasRepos ? (
        props.children(
          <>
            <NoProjects onAddProject={props.onAddProject} />
            {props.onWithoutProject ? (
              <ListGroup style={styles.field}>
                <ListRow
                  key="noProject"
                  title={t('newWorkspace.launcher.startWithoutProject', 'Start without a project')}
                  navigates
                  onPress={props.onWithoutProject}
                />
              </ListGroup>
            ) : null}
            {messageBot}
          </>
        )
      ) : (
        props.children(
          <>
            {props.ssh ? (
              <NewWorkspaceSshConnectionField
                repoName={props.ssh.repoName}
                sshGate={props.ssh.gate}
                onConnect={props.ssh.onConnect}
              />
            ) : null}
            {props.notice ? (
              <Text style={[styles.notice, styles.underTask]}>{props.notice}</Text>
            ) : null}
            {[...errors].filter(Boolean).map((error) => (
              <StartError
                key={error}
                error={error}
                hostId={props.hostId}
                runTarget={props.runTarget}
              />
            ))}
          </>
        )
      )}
    </>
  )
}

/** Why the last start failed; one an update would fix says so by the computer's name. */
function StartError({
  error,
  hostId,
  runTarget
}: { error: string } & Pick<Parameters<typeof NewWorktreeFormSheet>[0], 'hostId' | 'runTarget'>) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const t = useMobileTranslation()
  const feature = newerHostFeature(error, t)
  if (feature !== null) {
    return (
      <ListGroup style={styles.field}>
        <HostUpdateNotice
          variant="row"
          {...(hostId ? { hostId } : {})}
          feature={feature}
          {...(runTarget && parseExecutionHostId(runTarget.hostId)?.kind === 'runtime'
            ? { serverName: runTarget.label }
            : {})}
        />
      </ListGroup>
    )
  }
  const { message, details } = describeCreateError(error, t)
  return (
    <View style={[styles.startError, styles.underTask]}>
      <Text style={styles.startErrorText} accessibilityRole="alert">
        {message}
      </Text>
      {details ? <MobileStateDetails details={details} style={styles.startErrorDetails} /> : null}
    </View>
  )
}

function NoProjects({ onAddProject }: { onAddProject: ((way: AddProjectWay) => void) | null }) {
  const t = useMobileTranslation()
  return onAddProject ? (
    <MobileStateView
      icon={FolderGit2}
      title={t('components.newWorktreeFormSheet.noProjectsYet', 'No projects yet')}
    >
      <AddProjectChoices onPick={onAddProject} />
    </MobileStateView>
  ) : (
    <MobileStateView
      icon={FolderGit2}
      title={t('components.newWorktreeFormSheet.noProjectsFound', 'No projects found')}
    />
  )
}
