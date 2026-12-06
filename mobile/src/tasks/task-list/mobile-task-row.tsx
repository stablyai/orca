import { cn, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { ListRow, ListRowSeparatorContext } from '../../ui/components/ListRow'
import type { StatusTone } from '../../ui/components/Badge'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  getGitHubMergeChip,
  getGitLabMergeChip,
  getHostedReviewSignalTone
} from '../hosted-review/mobile-hosted-check-status'
import { formatUpdatedAt } from '../item-detail/mobile-tasks-item-mapping'
import { taskKindLabel } from '../item-detail/mobile-tasks-item-comments'
import { taskItemStateGlyph } from '../item-detail/mobile-tasks-item-state-glyph'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'

/** The one word a review row leads with: what blocks it or what's next, in its tone. */
export function taskRowStatus(
  item: TaskItem,
  t: Translate
): { label: string; tone: StatusTone } | null {
  const review =
    item.provider === 'github' && item.source.type === 'pr'
      ? { source: item.source, chip: getGitHubMergeChip(t, item.source) }
      : item.provider === 'gitlab' && item.source.type === 'mr'
        ? { source: item.source, chip: getGitLabMergeChip(t, item.source) }
        : null
  if (!review) {
    return null
  }
  if (review.source.state === 'draft') {
    return { label: t('tasks.row.draft', 'Draft'), tone: 'neutral' }
  }
  if (review.chip) {
    return { label: review.chip.label, tone: review.chip.tone }
  }
  // List reads often carry no merge metadata; checks and the review still say what's next.
  if (getHostedReviewSignalTone(review.source, 'checks') === 'danger') {
    return {
      label: t('auto.components.github.pr.merge.state.87fa36ac83', 'Checks failed'),
      tone: 'danger'
    }
  }
  return review.source.reviewDecision === 'APPROVED'
    ? { label: t('tasks.row.approved', 'Approved'), tone: 'success' }
    : null
}

// Where the item lives; the glyph carries kind and state except for Jira and todos.
function taskRowLocation(item: TaskItem): string {
  return item.provider === 'gitlabTodo'
    ? `${item.status} · ${item.subtitle}`
    : item.provider === 'jira'
      ? `${item.subtitle} · ${item.status}`
      : item.subtitle
}

/** One task as a list row: state glyph tile, title, "acme-web #482", time and review status. */
export function MobileTaskRow({
  item,
  last,
  subtitle,
  onPress
}: {
  item: TaskItem
  last: boolean
  /** The line under the title when the source picks its own facts (Linear's Show), with no time. */
  subtitle?: string
  onPress: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const glyph = taskItemStateGlyph(item, colors)
  const status = taskRowStatus(item, t)
  const meta = subtitle ?? taskRowLocation(item)
  const time = subtitle === undefined ? formatUpdatedAt(item.updatedAt) : ''
  return (
    <ListRowSeparatorContext value={!last}>
      <ListRow
        leading={{
          kind: 'custom',
          width: 40,
          node: (
            <View className="size-10 items-center justify-center rounded-md bg-fill">
              <Icon icon={glyph.icon} size={20} color={glyph.color} />
            </View>
          )
        }}
        title={item.title}
        subtitle={meta}
        meta={time || undefined}
        status={status ?? undefined}
        accessibilityLabel={[
          item.title,
          taskKindLabel(item),
          item.status,
          status?.label,
          meta,
          time
        ]
          .filter(Boolean)
          .join(', ')}
        onPress={onPress}
      />
    </ListRowSeparatorContext>
  )
}

/** A plain list's section header: footnote muted, 24 above (16 for the first), 8 below. */
export function MobileTaskListHeader({
  title,
  trailing,
  first
}: {
  title: string
  trailing?: string
  first: boolean
}) {
  return (
    <View className={cn('flex-row items-center gap-3 px-4 pb-2', first ? 'pt-4' : 'pt-6')}>
      <Text
        variant="footnote"
        tone="muted"
        accessibilityRole="header"
        numberOfLines={1}
        className="min-w-0 flex-1"
      >
        {title}
      </Text>
      {trailing !== undefined ? (
        <Text variant="footnote" tone="muted">
          {trailing}
        </Text>
      ) : null}
    </View>
  )
}
