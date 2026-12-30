import type { ProjectRowSheetModel } from './project-row-sheet-model'
import { View, ActivityIndicator, Text } from 'react-native'
import { GitHubReferenceLinks } from '../../components/markdown/links/GitHubReferenceLinks'
import { localizeGitHubTargetError } from '../../source-control/review/github-operations/github-target-invocation'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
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
  if (!projectRowItem) {
    return null
  }
  const detailError = projectRowDetailError ? (
    <Text style={styles.detailError}>
      {localizeGitHubTargetError(projectRowDetailError, t) ?? projectRowDetailError}
    </Text>
  ) : null
  // Board rows carry the text of draft issues only; null means it has not been read.
  const loadedBody = projectRowDetail?.provider === 'github' ? projectRowDetail.body : null
  const shownBody = projectRowType(projectRowItem)
    ? loadedBody
    : (projectRowItem.content.body ?? '')
  return projectRowDetailLoading ? (
    <View style={styles.detailLoading}>
      <ActivityIndicator size="small" color={colors.textSecondary} />
    </View>
  ) : detailError && !projectRowDetail ? (
    detailError
  ) : (
    <GitHubReferenceLinks url={projectRowItem.content.url}>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectMetadataEditors.title', 'Title')}
        </Text>
        <Text style={styles.detailLine}>{projectRowItem.content.title}</Text>
      </View>
      {shownBody === null ? null : (
        <View style={styles.detailSection}>
          <Text style={styles.detailSectionTitle}>
            {t('tasks.projectMetadataEditors.description', 'Description')}
          </Text>
          <MobileMarkdown
            content={shownBody}
            autoLoadRemoteImages
            imageUrls={
              projectRowDetail?.provider === 'github' ? projectRowDetail.imageUrls : undefined
            }
            fallback={t('tasks.projectMetadataEditors.noDescription', 'No description.')}
          />
        </View>
      )}
      {renderMobileTasksProjectComments(model)}
      {detailError}
    </GitHubReferenceLinks>
  )
}
