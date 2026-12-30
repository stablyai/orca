import { StyleSheet, View } from 'react-native'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { MobileStateDetails } from '../../components/feedback/MobileStateView'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { isTasksGitHubUpdateRefusal, TasksGitHubUpdateNotice } from './tasks-github-update-notice'

// More would push the list off a small phone; dismissing one brings up the next.
const SHOWN = 2

/** Above the list: what was refused on an item after, or before, its page was left. Newest first. */
export function TaskItemFailures({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  const newest = model.itemFailures.slice(-SHOWN).toReversed()
  return newest.map(({ key, name, text }) => {
    const tooOld = isTasksGitHubUpdateRefusal(text)
    const { message, details } = describeLoadError(text, t)
    return (
      <View key={key}>
        <HostRouteNoticeBanner
          tone="failure"
          message={tooOld ? name : `${name}: ${message}`}
          onDismiss={() => model.clearItemFailure(key)}
        />
        {tooOld ? (
          <TasksGitHubUpdateNotice message={text} model={model} />
        ) : details ? (
          <View style={styles.details}>
            <MobileStateDetails details={details} />
          </View>
        ) : null}
      </View>
    )
  })
}

const styles = StyleSheet.create({
  details: {
    alignItems: 'flex-start',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  }
})
