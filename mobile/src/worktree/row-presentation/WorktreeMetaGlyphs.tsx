import { ICON_STROKE } from '../../ui/icon'
import { CalendarClock, CircleDot, GitMerge, SquareTerminal, StickyNote } from 'lucide-react-native'
import type { MobilePalette } from '../../theme/mobile-theme'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { WorktreeMetaGlyphPresence } from './worktree-meta-glyph-presence'
import { prStateToken } from '../../source-control/review/status/pr-state-token'
import { statusColor } from '../../source-control/review/status/pr-sidebar-status-color'

// Use shared prStateToken to match sidebar badge: merged purple, open green, closed red, draft/unknown muted.
export function prStateColor(state: string, colors: MobilePalette): string {
  return statusColor(prStateToken(state), colors)
}

// Match desktop metadata order; mobile glyphs show presence, with full details reserved for sheet.
export function WorktreeMetaGlyphs({ presence }: { presence: WorktreeMetaGlyphPresence }) {
  const colors = useUiColors()
  if (!Object.values(presence).some(Boolean)) {
    return null
  }
  const color = colors.mutedForeground
  return (
    <View className="ml-0.5 flex-row items-center gap-1">
      {presence.notes && <StickyNote strokeWidth={ICON_STROKE} size={16} color={color} />}
      {presence.automation && <CalendarClock strokeWidth={ICON_STROKE} size={16} color={color} />}
      {presence.cli && <SquareTerminal strokeWidth={ICON_STROKE} size={16} color={color} />}
      {presence.issue && <CircleDot strokeWidth={ICON_STROKE} size={16} color={color} />}
      {presence.jira && <TaskProviderLogo provider="jira" size={16} color={color} />}
      {presence.linear && (
        <Text variant="caption" weight="bold" tone="muted">
          L
        </Text>
      )}
      {presence.gitLabMR && <GitMerge strokeWidth={ICON_STROKE} size={16} color={color} />}
    </View>
  )
}
