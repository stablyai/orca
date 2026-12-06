import type { TextStyle } from 'react-native'
import type { ReactNode } from 'react'
import { Button } from '../../ui/components/Button'
import { Text } from '../../ui/components/Text'
import { Icon, type UiIcon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { fontWeights, textStyles } from '../../ui/theme/tokens'
import type { UiColors } from '../../ui/theme/tokens'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

// ListRow's measures; the leading inset is the tree's per-depth indent, set at runtime.
export const EXPLORER_ROW_CLASS = 'min-h-11 flex-row items-center gap-3 py-3 pr-4'

// ListRow's 40 tile: fill, radius md, a 20 icon.
export function ExplorerRowTile({
  icon,
  colors,
  disabled = false
}: {
  icon: UiIcon
  colors: UiColors
  disabled?: boolean
}) {
  return (
    <View className="size-10 items-center justify-center rounded-md bg-fill">
      <Icon
        icon={icon}
        size={20}
        color={disabled ? colors.faintForeground : colors.mutedForeground}
      />
    </View>
  )
}

// The tile's 40 slot without the tile, so status rows line up with the names above them.
export function ExplorerRowLeadingSpace({ children }: { children?: ReactNode }) {
  return <View className="size-10 items-center justify-center">{children}</View>
}

// The clipped file-name text takes a style, not a variant: Paper's body / headline and subhead
// (React Native's 600, which iOS maps to SF Semibold).
export function explorerNameStyle(
  role: 'body' | 'headline' | 'subhead',
  color: string,
  italic = false
): TextStyle {
  return {
    ...(role === 'subhead' ? textStyles.subhead : textStyles.body),
    fontWeight: fontWeights[role === 'headline' ? 'semibold' : 'regular'].native,
    color,
    ...(italic ? { fontStyle: 'italic' } : null)
  }
}

/** A folder's (or a page's) failed read on its own line, with Retry trailing. */
export function ExplorerInlineError({
  paddingLeft,
  message,
  retryPath,
  onRetry
}: {
  paddingLeft: number
  message: string
  retryPath: string
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  return (
    <View className={EXPLORER_ROW_CLASS} style={{ paddingLeft }}>
      <ExplorerRowLeadingSpace />
      <Text variant="footnote" tone="danger" numberOfLines={1} className="min-w-0 flex-1">
        {message}
      </Text>
      <Button
        label={t('common.retry', 'Retry')}
        variant="tertiary"
        size="sm"
        onPress={onRetry}
        accessibilityLabel={t('files.fileExplorerRow.retryLoading', 'Retry loading {{path}}', {
          path: retryPath
        })}
      />
    </View>
  )
}
