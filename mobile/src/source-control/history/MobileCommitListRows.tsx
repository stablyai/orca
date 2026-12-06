import { StyleSheet } from 'react-native'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { Spinner } from '../../ui/components/Progress'
import { ChevronRightGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { uiColorsForScheme } from '../../ui/theme/use-ui-colors'
import type { MobileCommitsListItem } from './mobile-git-history'

type RowAction = { busy: boolean; disabled: boolean; onPress: () => void }
type CommitItem = Extract<MobileCommitsListItem, { kind: 'commit' }>
type BaseItem = Extract<MobileCommitsListItem, { kind: 'base' }>

// ListRow's 16 inset, the 24 timeline slot, then 12: where the subject and the hairline start.
const ROW_TEXT_INSET = 52

// Zero sides are dropped, like desktop's diff stats. The counts keep the diff colours.
export function CommitLineStat({ added, removed }: { added: number; removed: number }) {
  const colors = useMobileColors()
  if (added === 0 && removed === 0) {
    return null
  }
  return (
    <Text variant="mono" tone="muted">
      {added > 0 ? (
        <Text variant="mono" tone="inherit" style={{ color: colors.gitDecorationAdded }}>
          +{added}
        </Text>
      ) : null}
      {added > 0 && removed > 0 ? ' ' : null}
      {removed > 0 ? (
        <Text variant="mono" tone="inherit" style={{ color: colors.gitDecorationDeleted }}>
          −{removed}
        </Text>
      ) : null}
    </Text>
  )
}

export function BranchBaseRow({ item, update }: { item: BaseItem; update: RowAction | null }) {
  const t = useMobileTranslation()
  const baseRef = item.baseRefName
  return (
    <View className="flex-row items-stretch gap-3 px-4">
      <Timeline lineAbove={item.lineAbove} lineBelow={false} marker="base" />
      <View className="min-w-0 flex-1 flex-row items-center gap-2 py-3">
        <View className="min-w-0 flex-1">
          <Text variant="headline" numberOfLines={1}>
            {t('sourceControl.commits.branchedFrom', 'Branched from {{baseRef}}', { baseRef })}
          </Text>
          {/* The title names the base, so the line under it only counts what the base gained. */}
          <Text variant="subhead" tone="muted" numberOfLines={1}>
            {item.behind === 0
              ? t('sourceControl.commits.baseUpToDate', 'Up to date')
              : item.behind === 1
                ? t('sourceControl.commits.baseNewer_one', '1 newer commit', { count: 1 })
                : t('sourceControl.commits.baseNewer_other', '{{count}} newer commits', {
                    count: item.behind
                  })}
          </Text>
        </View>
        {update === null ? null : update.busy ? (
          <Spinner />
        ) : (
          <Button
            label={t('sourceControl.commits.updateBranch', 'Update branch')}
            variant="secondary"
            size="sm"
            disabled={update.disabled}
            onPress={update.onPress}
          />
        )}
      </View>
    </View>
  )
}

// A plain element builder, not a component, so the list's renderItem returns the pressable row itself.
export function renderCommitRow(
  item: CommitItem,
  onPress: (id: string) => void,
  scheme: MobileColorScheme
) {
  const colors = uiColorsForScheme(scheme)
  const { row } = item
  return (
    <Pressable
      onPress={() => onPress(row.id)}
      accessibilityRole="button"
      accessibilityLabel={row.subject}
    >
      {({ pressed }) => (
        <MotionSurface
          className="flex-row items-stretch gap-3 px-4"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Timeline
            lineAbove={item.lineAbove}
            lineBelow={item.lineBelow}
            marker={item.pushed === false ? 'hollow' : 'filled'}
          />
          <View className="min-w-0 flex-1 flex-row items-center gap-2 py-3">
            <View className="min-w-0 flex-1">
              <Text variant="headline" numberOfLines={1}>
                {row.subject}
              </Text>
              <Text variant="subhead" tone="muted" numberOfLines={1}>
                {/* Only the SHA is code; the author and time read as text. */}
                <Text variant="mono" tone="inherit">
                  {row.shortId}
                </Text>
                {[row.author, row.relativeTime]
                  .filter(Boolean)
                  .map((part) => ` · ${part}`)
                  .join('')}
              </Text>
            </View>
            <CommitLineStat added={row.insertions} removed={row.deletions} />
            <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
          </View>
          <View
            pointerEvents="none"
            className="absolute right-0 bottom-0 bg-separator"
            style={{ left: ROW_TEXT_INSET, height: StyleSheet.hairlineWidth }}
          />
        </MotionSurface>
      )}
    </Pressable>
  )
}

const DOT_CLASS = {
  // Hollow dots are commits origin does not have yet, as in the approved mock.
  hollow: 'size-2.5 rounded-full border-2 border-brand-text',
  filled: 'size-2.5 rounded-full bg-muted-foreground',
  base: 'size-2.5 border border-muted-foreground'
} as const

// ListRow's 24 leading slot: the dot sits centred in it and the subject starts 12 after.
function Timeline({
  lineAbove,
  lineBelow,
  marker
}: {
  lineAbove: boolean
  lineBelow: boolean
  marker: 'hollow' | 'filled' | 'base'
}) {
  return (
    <View className="w-6 items-center">
      <View className={cn('w-px flex-1', lineAbove && 'bg-separator')} />
      <View className={DOT_CLASS[marker]} />
      <View className={cn('w-px flex-1', lineBelow && 'bg-separator')} />
    </View>
  )
}
