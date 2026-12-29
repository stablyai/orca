import type { ProjectRowSheetModel } from './project-row-sheet-model'
import { View, ActivityIndicator, Text } from 'react-native'
import { GitHubReferenceLinks } from '../../components/markdown/links/GitHubReferenceLinks'
import { localizeGitHubTargetError } from '../../source-control/review/github-operations/github-target-invocation'
import { renderMobileTasksProjectIssueMetadata } from './mobile-tasks-project-metadata-editors'
import { renderMobileTasksProjectReviewPanels } from './mobile-tasks-project-review-panels'
import { renderMobileTasksProjectComments } from './mobile-tasks-project-comments'

export function renderMobileTasksProjectLoadedDetail(model: ProjectRowSheetModel) {
  const {
    colors,
    styles,
    t,
    projectRowDetail,
    projectRowDetailError,
    projectRowDetailLoading,
    projectRowItem
  } = model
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
    <GitHubReferenceLinks url={projectRowItem?.content.url}>
      {renderMobileTasksProjectIssueMetadata(model)}
      {renderMobileTasksProjectReviewPanels(model)}
      {renderMobileTasksProjectComments(model)}
      {detailError}
    </GitHubReferenceLinks>
  )
}
