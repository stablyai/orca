import { StyleSheet } from 'react-native'
import { Check } from 'lucide-react-native'
import { isResolvedPRCommentGroup } from '../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { MotionSurface, Pressable, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileDiffReviewThread } from '../diff-actions/mobile-diff-review-github'
import {
  PrThreadRow,
  prCommentAuthorName,
  type PrThreadActions
} from '../pull-request/comments/PrThreadRow'

const NO_BOT_OVERRIDES: ReadonlySet<string> = new Set()

// A GitHub thread under its line, as the Comments page shows it; a resolved one is a single quiet line.
export function MobileDiffReviewThreadRow({
  thread,
  actions,
  now,
  onOpenThread
}: {
  thread: MobileDiffReviewThread
  actions: PrThreadActions | undefined
  now: number
  onOpenThread: (focusReply: boolean) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  if (!isResolvedPRCommentGroup(thread)) {
    return (
      <PrThreadRow
        group={thread}
        actions={actions}
        botAuthorOverrides={NO_BOT_OVERRIDES}
        now={now}
        onOpenThread={onOpenThread}
        atLine
      />
    )
  }
  const author = prCommentAuthorName(thread.root.author)
  const count = thread.replies.length + 1
  return (
    <Pressable onPress={() => onOpenThread(false)} accessibilityRole="button">
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 flex-row items-center gap-2 px-4"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Icon icon={Check} size={16} color={colors.mutedForeground} />
          <Text variant="footnote" tone="muted" numberOfLines={1} className="flex-1">
            {count === 1
              ? t(
                  'pullRequest.commentsSection.resolvedThreadSingle',
                  'Resolved thread by {{author}}',
                  { author }
                )
              : t(
                  'pullRequest.commentsSection.resolvedThreadCount',
                  'Resolved thread by {{author}} ({{count}})',
                  { author, count }
                )}
          </Text>
          <View
            pointerEvents="none"
            className="absolute right-0 bottom-0 left-0 bg-separator"
            style={{ height: StyleSheet.hairlineWidth }}
          />
        </MotionSurface>
      )}
    </Pressable>
  )
}
