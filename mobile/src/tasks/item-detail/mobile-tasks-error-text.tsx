import { useMemo } from 'react'
import { Text, type StyleProp, type TextStyle } from 'react-native'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { hostUpdateRefusal } from '../../host-update-notice/host-update-refusals'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { localizeGitHubTargetError } from '../../source-control/review/github-operations/github-target-invocation'
import { taskRepoServer } from '../repositories/task-repo-host-routing'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'

/** Whether a task error is a host too old to edit GitHub items from the phone. */
export function isTasksGitHubUpdateRefusal(message: string | null | undefined): boolean {
  const refusal = hostUpdateRefusal(message)
  return refusal === 'github' || refusal === 'github-desktop'
}

// The open item's repo runs on a server the computer relays to: that server refused, so it is named.
// Back on the list the item is gone; with any server repo listed, the refusal names the server generically.
function useItemServerName(
  model: ConnectionPresentationModel,
  skip: boolean,
  someServer: string
): string | undefined {
  const item = model.actionItem
  const repoId = item?.provider === 'github' ? item.source.repoId : undefined
  const { hostedRepos, repoHostLabels } = model
  // Typing a comment re-renders the page; the repo search waits for the item or repos to change.
  return useMemo(() => {
    if (skip) {
      return undefined
    }
    if (!repoId) {
      return hostedRepos.some((repo) => taskRepoServer(repo)) ? someServer : undefined
    }
    const server = taskRepoServer(hostedRepos.find((repo) => repo.id === repoId))
    return server ? (repoHostLabels?.hostLabelById?.get(server) ?? someServer) : undefined
  }, [skip, repoId, hostedRepos, repoHostLabels, someServer])
}

/** The update notice for that refusal: the item's server, or the relaying computer when only it is too old. */
export function TasksGitHubUpdateNotice(props: {
  message: string | null | undefined
  model: ConnectionPresentationModel
}) {
  const t = useMobileTranslation()
  const desktop = hostUpdateRefusal(props.message) === 'github-desktop'
  const serverName = useItemServerName(
    props.model,
    desktop,
    t('tasks.github.repositoryServer', 'the server running this repository')
  )
  return (
    <ListGroup>
      <HostUpdateNotice
        variant="row"
        {...(desktop ? { computer: true } : serverName ? { serverName } : {})}
        feature={t('tasks.github.needsNewerOrca', 'Editing GitHub items needs a newer version.')}
      />
    </ListGroup>
  )
}

/** A task field's error line, or the update notice when the host is too old for it. */
export function TasksErrorText(props: {
  message: string
  model: ConnectionPresentationModel
  style: StyleProp<TextStyle>
}) {
  const t = useMobileTranslation()
  return isTasksGitHubUpdateRefusal(props.message) ? (
    <TasksGitHubUpdateNotice message={props.message} model={props.model} />
  ) : (
    <Text style={props.style}>{localizeGitHubTargetError(props.message, t) ?? props.message}</Text>
  )
}
