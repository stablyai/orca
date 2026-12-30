import { useState } from 'react'
import { GitPullRequest } from 'lucide-react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { taskPreflightRead } from '../screen-state/mobile-task-runtime-operations'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { TaskErrorBanner } from './task-error-banner'

/** GitHub can't be read because the computer has no `gh`: what to do there, then look again. */
function useGitHubSetup(model: ConnectionPresentationModel) {
  const t = useMobileTranslation()
  const computer = useHostDisplay(useHostProfile(model.hostId)).title
  const [checking, setChecking] = useState(false)
  const checkAgain = () => {
    const { client } = model
    if (!client || checking) {
      return
    }
    setChecking(true)
    // Forced: the computer keeps its last answer for a while.
    void taskPreflightRead
      .request(client, { force: true })
      .catch(() => {})
      .then(() => {
        setChecking(false)
        model.retryTasksHydration()
      })
  }
  return {
    title: t('tasks.setUpGitHub.title', 'Set up GitHub on {{computer}}', { computer }),
    steps: t('tasks.setUpGitHub.steps', 'Install the GitHub CLI there, then run gh auth login.'),
    checking,
    checkAgain
  }
}

/** In place of a list that has nothing else to show. */
export function SetUpGitHub(props: { model: ConnectionPresentationModel; bottomInset: number }) {
  const t = useMobileTranslation()
  const { title, steps, checking, checkAgain } = useGitHubSetup(props.model)
  return (
    <MobileStateView
      icon={GitPullRequest}
      loading={checking}
      title={title}
      message={steps}
      action={
        checking
          ? null
          : {
              label: t('components.jiraConnectPrompt.checkAgain', 'Check again'),
              onPress: checkAgain
            }
      }
      bottomInset={props.bottomInset}
    />
  )
}

/** Above the rows other sources have. */
export function SetUpGitHubBanner({ model }: { model: ConnectionPresentationModel }) {
  const { title, steps, checkAgain } = useGitHubSetup(model)
  return <TaskErrorBanner error={`${title}. ${steps}`} onRetry={checkAgain} />
}
