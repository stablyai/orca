import { FlatList, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { GitFileStatus } from '#shared/git/status/git-status-types'
import type { GitHubPRFile } from '#shared/github/pull-requests/pull-request-types'
import {
  MobileLoadErrorState,
  MobileStateView
} from '../../../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { layout, spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { GitFileRow } from '../../../changes/MobileSourceControlFileRows'
import { prChangesSummary } from '../overview/PrTabOverviewCards'
import { NotReady, ScreenFrame, type ScreenProps } from '../pr-tab-screen-frame'
import { livePrDetails, readyPrData } from '../use-mobile-pr-tab'

const VIEWED_TICK = 16

/** The pull request's files; each opens its diff, and Back leads to the pull request. */
export function PrFilesScreen({
  tab,
  onBack,
  bottomInset = 0,
  onOpenFile,
  onPressInFile
}: ScreenProps) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const data = readyPrData(tab)
  const summary = data && prChangesSummary(data, t)
  const rawDetails = data?.details ?? null
  const details = livePrDetails(rawDetails)
  const files = details?.files
  // A placeholder means the details read failed; only null is still loading.
  const filesUnavailable = rawDetails !== null && !files
  const someViewed = files?.some((file) => file.viewerViewedState === 'VIEWED')
  return (
    <ScreenFrame
      title={summary?.title ?? t('sourceControl.hubTab.changes', 'Changes')}
      subtitle={summary?.meta}
      onBack={onBack}
      provider={tab.provider}
    >
      {filesUnavailable ? (
        <MobileLoadErrorState
          error={t('files.fileExplorerPanel.loadFailed', 'Unable to load files')}
          onRetry={() => tab.refetch({ includeDetails: true, refresh: true })}
        />
      ) : files ? (
        <FlatList
          data={files}
          keyExtractor={(file) => file.path}
          ListEmptyComponent={
            <MobileStateView title={t('sourceControl.content.noChanges', 'No changes')} />
          }
          contentContainerStyle={{
            paddingHorizontal: layout.screenInset,
            paddingBottom: bottomInset + spacing.lg
          }}
          renderItem={({ item: file }) => (
            <GitFileRow
              status={fileStatus(file.status)}
              path={file.path}
              oldPath={file.oldPath}
              added={file.additions}
              removed={file.deletions}
              disabled={!onOpenFile}
              onPressIn={() => onPressInFile?.(file.path)}
              onPress={() => onOpenFile?.(file.path)}
              accessibilityLabel={
                file.viewerViewedState === 'VIEWED'
                  ? t('components.diffReviewFilesSheet.viewedFile', '{{path}} viewed', {
                      path: file.path
                    })
                  : t('sourceControl.fileRows.openChangedFile', 'Open changed file {{path}}', {
                      path: file.path
                    })
              }
              trailing={
                someViewed ? (
                  <View style={{ width: VIEWED_TICK }}>
                    {file.viewerViewedState === 'VIEWED' ? (
                      <Check size={VIEWED_TICK} color={colors.textMuted} strokeWidth={2.2} />
                    ) : null}
                  </View>
                ) : null
              }
            />
          )}
        />
      ) : (
        <NotReady tab={tab} />
      )}
    </ScreenFrame>
  )
}

function fileStatus(status: GitHubPRFile['status']): GitFileStatus {
  switch (status) {
    case 'removed':
      return 'deleted'
    case 'changed':
    case 'unchanged':
      return 'modified'
    case 'added':
    case 'modified':
    case 'renamed':
    case 'copied':
      return status
  }
}
