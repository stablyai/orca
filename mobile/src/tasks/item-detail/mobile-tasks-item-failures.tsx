import { View } from 'react-native'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { isTasksGitHubUpdateRefusal, TasksGitHubUpdateNotice } from './mobile-tasks-error-text'

/** Above the list: what was refused on an item after, or before, its page was left. */
export function TaskItemFailures({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  return model.itemFailures.map(({ key, name, text }) => {
    const tooOld = isTasksGitHubUpdateRefusal(text)
    return (
      <View key={key}>
        <HostRouteNoticeBanner
          tone="failure"
          message={tooOld ? name : `${name}: ${describeLoadError(text, t).message}`}
          onDismiss={() => model.clearItemFailure(key)}
        />
        {tooOld ? <TasksGitHubUpdateNotice message={text} model={model} /> : null}
      </View>
    )
  })
}
