import { useState } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { cn, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { Spinner } from '../../../../ui/components/Progress'
import type { PrSidebarData } from '../mobile-pr-sidebar-state'
import { isPrSidebarDetailsPlaceholder } from '../mobile-pr-sidebar-state'
import { canEditPRTitle } from '../actions/pr-title-edit'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { PrMarkdown } from '../PrMarkdown'
import type { MobilePrTab } from '../use-mobile-pr-tab'

export type PrChangesSummary = { title: string; meta: string; additions: number; deletions: number }

// The PR's files as one row of the gates group: "12 files changed", +340 −44, "3 of 12 viewed · 6 comments".
export function prChangesSummary(data: PrSidebarData, t: Translate): PrChangesSummary | null {
  const details = data.details && !isPrSidebarDetailsPlaceholder(data.details) ? data.details : null
  // Older hosts send no file list; a zero row would claim the PR is empty.
  const files = details?.files
  if (!files || files.length === 0) {
    return null
  }
  const viewed = files.filter((file) => file.viewerViewedState === 'VIEWED').length
  const inlineComments = details.comments.filter((comment) => comment.path).length
  const meta = [
    t('pullRequest.tab.viewedOf', '{{viewed}} of {{total}} viewed', {
      viewed,
      total: files.length
    }),
    inlineComments === 0
      ? null
      : inlineComments === 1
        ? t('pullRequest.tab.fileComments_one', '{{count}} comment', { count: inlineComments })
        : t('pullRequest.tab.fileComments_other', '{{count}} comments', { count: inlineComments })
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    title:
      files.length === 1
        ? t('pullRequest.tab.filesChanged_one', '{{count}} file changed', { count: files.length })
        : t('pullRequest.tab.filesChanged_other', '{{count}} files changed', {
            count: files.length
          }),
    meta,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0)
  }
}

/** The changes row's value: lines added and removed in their diff colours. */
export function PrChangesValue({ summary }: { summary: PrChangesSummary }) {
  const colors = useMobileColors()
  return (
    <Text variant="body" tone="muted" numberOfLines={1} className="tabular-nums">
      <Text tone="inherit" style={{ color: colors.gitDecorationAdded }}>
        +{summary.additions}
      </Text>{' '}
      <Text tone="inherit" style={{ color: colors.gitDecorationDeleted }}>
        −{summary.deletions}
      </Text>
    </Text>
  )
}

const COLLAPSED_DESCRIPTION_HEIGHT = 84

export function PrDescription({
  tab,
  data,
  grouped = false
}: {
  tab: MobilePrTab
  data: PrSidebarData
  /** On the hub's grouped page the description sits in a card under its header. */
  grouped?: boolean
}) {
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const details = data.details
  const failed = details != null && isPrSidebarDetailsPlaceholder(details)
  const body = details && !failed ? details.body : ''
  const editable = canEditPRTitle(data.pr.state) && details !== null && !failed
  return (
    <View>
      <View className={cn('flex-row items-center pt-6 pb-2', grouped ? 'px-8' : 'px-4')}>
        <Text variant="footnote" tone="muted" accessibilityRole="header" className="flex-1">
          {t('pullRequest.commentsSection.description', 'Description')}
        </Text>
        {editable ? (
          // A 32 sm button overhangs the 18 header line instead of growing it.
          <View className="-my-2">
            <Button
              label={t('pullRequest.tab.edit', 'Edit')}
              variant="tertiary"
              size="sm"
              onPress={tab.openEditDescriptionSheet}
              accessibilityLabel={t('pullRequest.tab.editDescription', 'Edit description')}
            />
          </View>
        ) : null}
      </View>
      <View className={grouped ? 'mx-4 rounded-lg bg-card px-4 py-3' : 'px-4'}>
        {details === null ? (
          <View className="items-center py-2">
            <Spinner />
          </View>
        ) : failed ? (
          <Text variant="body" tone="muted">
            {t(
              'pullRequest.commentsSection.descriptionLoadFailed',
              'Could not load description. Tap refresh to try again.'
            )}
          </Text>
        ) : body.trim() ? (
          <>
            <AutoHeight maxHeight={expanded ? undefined : COLLAPSED_DESCRIPTION_HEIGHT}>
              <View
                onLayout={(event) =>
                  setOverflows(event.nativeEvent.layout.height > COLLAPSED_DESCRIPTION_HEIGHT)
                }
              >
                <PrMarkdown content={body} url={data.pr.url} document />
              </View>
            </AutoHeight>
            {overflows ? (
              // The ghost button's 12 inset sits outside the text column, so its word lines up.
              <View className="-ml-3 items-start pt-2">
                <Button
                  label={
                    expanded
                      ? t('pullRequest.tab.showLess', 'Show less')
                      : t('pullRequest.tab.showMore', 'Show more')
                  }
                  variant="tertiary"
                  size="sm"
                  onPress={() => setExpanded((value) => !value)}
                />
              </View>
            ) : null}
          </>
        ) : (
          <Text variant="body" tone="muted">
            {t('pullRequest.commentsSection.noDescription', 'No description provided.')}
          </Text>
        )}
      </View>
    </View>
  )
}
