import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { View, ActivityIndicator, Text } from 'react-native'
import { localizeGitHubTargetError } from '../../source-control/review/github-operations/github-target-invocation'
import { renderMobileTasksProjectIssueMetadata } from './mobile-tasks-project-metadata-editors'
import { renderMobileTasksProjectReviewPanels } from './mobile-tasks-project-review-panels'
import { renderMobileTasksProjectComments } from './mobile-tasks-project-comments'

export function renderMobileTasksProjectLoadedDetail(model: ConnectionPresentationModel) {
  const { colors, styles, t, projectRowDetail, projectRowDetailError, projectRowDetailLoading } =
    model
  const detailError = projectRowDetailError ? (
    <Text style={styles.detailError}>
      {localizeGitHubTargetError(projectRowDetailError, t) ?? projectRowDetailError}
    </Text>
  ) : null
  return projectRowDetailLoading ? (
    <View style={styles.detailLoading}>
      <ActivityIndicator size="small" color={colors.textSecondary} />
    </View>
  ) : detailError && !projectRowDetail ? (
    detailError
  ) : (
    <>
      {renderMobileTasksProjectIssueMetadata(model)}
      {renderMobileTasksProjectReviewPanels(model)}
      {renderMobileTasksProjectComments(model)}
      {detailError}
    </>
  )
}
