import { useRef, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { ChevronRight, X } from 'lucide-react-native'
import { TailClippedText } from '../../components/list/TailClippedText'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { fontWeights, textStyles } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { isPathTitle, type MobileSessionTabRow } from './mobile-session-tab-rows'

/** A sidebar row: tap to go there; × (when given) closes it, › marks a page it opens. The open tab keeps the pressed fill. */
export function SidebarRow({
  accessibilityLabel,
  current = false,
  pane = false,
  closeLabel,
  opensPage = false,
  onPress,
  onClose,
  onCurrentLayout,
  children
}: {
  accessibilityLabel: string
  current?: boolean
  /** A split's pane, indented under its tab. */
  pane?: boolean
  closeLabel?: string
  opensPage?: boolean
  onPress: () => void
  onClose?: () => void
  /** Told where the current row is once it has laid out, so the list can show it. */
  onCurrentLayout?: (row: HostInstance) => void
  children: ReactNode
}) {
  const colors = useUiColors()
  const rowRef = useRef<HostInstance>(null)
  return (
    <Pressable
      ref={rowRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: current }}
      onPress={onPress}
      onLayout={
        current && onCurrentLayout
          ? () => {
              if (rowRef.current) {
                onCurrentLayout(rowRef.current)
              }
            }
          : undefined
      }
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'flex-row items-center gap-3 rounded-md',
            // 44 pt for one line, 58 with an ask under it; a pane indents under its tab's mark.
            pane ? 'min-h-10 py-1 pl-11' : 'min-h-11 py-2.5 pl-3'
          )}
          style={pressFillStyle(pressed || current, colors.fillPressed)}
        >
          {children}
          {onClose ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              className={CLOSE_SLOT_CLASS}
              onPress={(event) => {
                event.stopPropagation()
                onClose()
              }}
            >
              {({ pressed: closePressed }) => (
                <MotionSurface
                  className="size-11 items-center justify-center rounded-full"
                  style={pressFillStyle(closePressed, colors.fillPressed)}
                >
                  <Icon icon={X} size={16} color={colors.mutedForeground} />
                </MotionSurface>
              )}
            </Pressable>
          ) : opensPage ? (
            <View className={cn(CLOSE_SLOT_CLASS, 'items-center justify-center')}>
              <Icon icon={ChevronRight} size={16} color={colors.faintForeground} />
            </View>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

/** The tab's mark with its agent's state on the corner, ringed in the sidebar's ground. */
export function SidebarRowMark({
  mark,
  state
}: {
  mark: ReactNode
  state: MobileSessionTabRow['dotState']
}) {
  const ground = useSidebarGround()
  const dot = state && state !== 'idle' ? state : undefined
  return (
    <View className="size-5 items-center justify-center">
      {mark}
      {dot ? (
        <View
          className="absolute -right-1.5 -bottom-1 rounded-full p-0.5"
          style={{ backgroundColor: ground }}
        >
          <AgentStateDot state={dot} decorative />
        </View>
      ) : null}
    </View>
  )
}

/** The title, bold while unread, and an optional second line (what a waiting agent asks). */
export function SidebarRowText({
  title,
  unread,
  children
}: {
  title: ReactNode
  unread: boolean
  children?: ReactNode
}) {
  const colors = useUiColors()
  return (
    <View className="min-w-0 flex-1">
      {typeof title === 'string' && isPathTitle(title) ? (
        // TailClippedText takes a style: Paper's body at the row's weight.
        <TailClippedText
          style={{
            ...textStyles.body,
            fontWeight: unread ? fontWeights.semibold.native : fontWeights.medium.native,
            color: colors.foreground
          }}
        >
          {title}
        </TailClippedText>
      ) : (
        // A tab is a thing in a list, semibold while unread.
        <Text weight={unread ? 'semibold' : 'medium'} numberOfLines={1}>
          {title}
        </Text>
      )}
      {children}
    </View>
  )
}

/** A waiting agent's ask: the state word in the needs-you colour, then what it wants. */
export function SidebarRowAsk({
  row
}: {
  row: Pick<MobileSessionTabRow, 'stateWord' | 'content' | 'dotState'>
}) {
  const t = useMobileTranslation()
  if (!row.stateWord && !row.content) {
    return null
  }
  return (
    <Text variant="subhead" tone="muted" numberOfLines={1}>
      <Text
        variant="subhead"
        weight="semibold"
        tone={row.dotState === 'failed' ? 'danger' : 'warning'}
      >
        {row.stateWord || t('session.sidebar.needsYou', 'Needs you')}
      </Text>
      {row.content ? ` ${row.content}` : ''}
    </Text>
  )
}

/** A section's label, the list's 13 pt label lined up with the rows' marks, with its count. */
export function SidebarLabel({ title, count }: { title: string; count?: number }) {
  return (
    // Paper's section header, lined up with the rows' marks.
    <View className="flex-row items-baseline gap-1.5 pt-4 pb-1.5 pl-3">
      <Text variant="footnote" tone="muted" numberOfLines={1}>
        {title}
      </Text>
      {count ? (
        <Text variant="footnote" tone="muted">
          {count}
        </Text>
      ) : null}
    </View>
  )
}

export const SIDEBAR_MARK_SIZE = 20

// 44 tall; its glyph sits 22 pt from the panel's edge.
const CLOSE_SLOT_CLASS = '-my-2.5 -mr-1 size-11'

/** The sidebar's ground: grouped grey under the white card in light, the card's lift in dark. */
export function useSidebarGround(): string {
  const colors = useUiColors()
  return useMobileColorScheme() === 'dark' ? colors.card : colors.backgroundGrouped
}
