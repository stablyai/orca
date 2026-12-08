import type { DiffHunkLine } from '../../../../../../src/shared/github/comments/pr-comment-diff-hunk'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'

// The lines a thread is about, as GitHub anchored them, tinted like the diff they came from.
export function PrThreadCode({ lines }: { lines: DiffHunkLine[] }) {
  const colors = useMobileColors()
  if (lines.length === 0) {
    return null
  }
  return (
    <View className="overflow-hidden rounded-sm bg-fill">
      {lines.map((line) => (
        <Text
          key={line.index}
          variant="mono"
          numberOfLines={1}
          className="px-2"
          // Added and removed lines keep the diff's own grounds.
          style={
            line.sign === '+'
              ? { backgroundColor: colors.diffAddedBg }
              : line.sign === '-'
                ? { backgroundColor: colors.diffDeletedBg }
                : undefined
          }
        >
          <Text variant="mono" tone="faint">
            {line.number ?? ' '}{' '}
          </Text>
          <Text variant="mono" tone="faint">
            {line.sign}
          </Text>{' '}
          {line.text}
        </Text>
      ))}
    </View>
  )
}
