import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { View } from '../../ui/primitives'
import { Spinner } from '../../ui/components/Progress'
import { DetailErrorText } from '../item-detail/mobile-tasks-detail-parts'
import { renderMobileTasksProjectIssueMetadata } from './mobile-tasks-project-metadata-editors'
import { renderMobileTasksProjectReviewPanels } from './mobile-tasks-project-review-panels'
import { renderMobileTasksProjectComments } from './mobile-tasks-project-comments'

export function renderMobileTasksProjectLoadedDetail(model: ConnectionPresentationModel) {
  const { projectRowDetail, projectRowDetailError, projectRowDetailLoading } = model
  const detailError = projectRowDetailError ? (
    <DetailErrorText>{projectRowDetailError}</DetailErrorText>
  ) : null
  return projectRowDetailLoading ? (
    <View className="items-center py-4">
      <Spinner />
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
