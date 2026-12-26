import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import {
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  LoaderCircle,
  MessageCircle,
  type LucideIcon
} from 'lucide-react-native'
import type { PrGateRow, PrGateTone } from './pr-tab-gates'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { pullRequestFileTotal } from '../../../../../../src/shared/github/pull-requests/pull-request-file-total'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { pressedStyle } from '../../../../theme/mobile-theme'
import type { PrSidebarData } from '../mobile-pr-sidebar-state'
import { isPrSidebarDetailsPlaceholder } from '../mobile-pr-sidebar-state'
import { canEditPRTitle } from '../actions/pr-title-edit'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { PrMarkdown } from '../PrMarkdown'
import type { MobilePrTab } from '../use-mobile-pr-tab'
import { prTabStylesSheet } from '../pr-tab-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

export type PrChangesSummary = { title: string; meta: string; additions: number; deletions: number }

// The PR's files as one row of the gates group: "12 files changed", +340 −44, "3 of 12 viewed · 6 comments".
export function prChangesSummary(data: PrSidebarData, t: Translate): PrChangesSummary | null {
  const details = data.details && !isPrSidebarDetailsPlaceholder(data.details) ? data.details : null
  // Older hosts send no file list; a zero row would claim the PR is empty.
  const files = details?.files
  if (!files || files.length === 0) {
    return null
  }
  const total = pullRequestFileTotal(files.length, details.item.changedFiles)
  let additions = 0
  let deletions = 0
  for (const file of files) {
    additions += file.additions
    deletions += file.deletions
  }
  if (total > files.length) {
    additions = details.item.additions ?? additions
    deletions = details.item.deletions ?? deletions
  }
  const viewed = files.filter((file) => file.viewerViewedState === 'VIEWED').length
  const inlineComments = details.comments.filter((comment) => comment.path).length
  const meta = [
    t('pullRequest.tab.viewedOf', '{{viewed}} of {{total}} viewed', {
      viewed,
      total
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
      total === 1
        ? t('pullRequest.tab.filesChanged_one', '{{count}} file changed', { count: total })
        : t('pullRequest.tab.filesChanged_other', '{{count}} files changed', { count: total }),
    meta,
    additions,
    deletions
  }
}

const GATE_ICON: Record<Exclude<PrGateTone, 'loading'>, LucideIcon> = {
  passed: CircleCheck,
  blocking: CircleX,
  waiting: CircleDashed,
  idle: CircleMinus
}

export function PrGateIcon({ row }: { row: PrGateRow }) {
  const colors = useMobileColors()
  if (row.tone === 'loading') {
    return <ActivityIndicator size="small" color={colors.textSecondary} />
  }
  const Icon =
    row.tone === 'waiting' && row.key === 'threads'
      ? MessageCircle
      : row.tone === 'waiting' && row.key === 'checks'
        ? LoaderCircle
        : GATE_ICON[row.tone]
  const color =
    row.tone === 'passed'
      ? colors.statusGreen
      : row.tone === 'blocking'
        ? colors.statusRed
        : row.tone === 'waiting'
          ? colors.statusAmber
          : colors.textMuted
  return <Icon size={20} color={color} strokeWidth={2} />
}

/** The changes row's value: lines added and removed in their diff colours. */
export function PrChangesValue({ summary }: { summary: PrChangesSummary }) {
  const styles = useThemedStyles(prTabStylesSheet)
  return (
    <Text style={styles.changesValue} numberOfLines={1}>
      <Text style={styles.additions}>+{summary.additions}</Text>{' '}
      <Text style={styles.deletions}>−{summary.deletions}</Text>
    </Text>
  )
}

const COLLAPSED_DESCRIPTION_HEIGHT = 84

export function PrDescription({ tab, data }: { tab: MobilePrTab; data: PrSidebarData }) {
  const styles = useThemedStyles(prTabStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const details = data.details
  const failed =
    details != null && (isPrSidebarDetailsPlaceholder(details) || details.bodyUnavailable === true)
  const body = details && !failed ? details.body : ''
  const editable = canEditPRTitle(data.pr.state) && details !== null && !failed
  return (
    <View>
      <View style={styles.descriptionHeader}>
        <Text style={styles.sectionLabel}>
          {t('pullRequest.commentsSection.description', 'Description')}
        </Text>
        {editable ? (
          <Pressable
            onPress={tab.openEditDescriptionSheet}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('pullRequest.tab.editDescription', 'Edit description')}
            style={({ pressed }) => pressed && pressedStyle}
          >
            <Text style={styles.textAction}>{t('pullRequest.tab.edit', 'Edit')}</Text>
          </Pressable>
        ) : null}
      </View>
      {details === null ? (
        <ActivityIndicator color={colors.textSecondary} />
      ) : failed ? (
        <Text style={styles.descriptionMuted}>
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
            <Pressable
              onPress={() => setExpanded((value) => !value)}
              accessibilityRole="button"
              hitSlop={8}
            >
              <Text style={styles.showMore}>
                {expanded
                  ? t('pullRequest.tab.showLess', 'Show less')
                  : t('pullRequest.tab.showMore', 'Show more')}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : (
        <Text style={styles.descriptionMuted}>
          {t('pullRequest.commentsSection.noDescription', 'No description provided.')}
        </Text>
      )}
    </View>
  )
}
