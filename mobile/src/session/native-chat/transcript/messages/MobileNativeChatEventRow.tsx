import type { ReactNode } from 'react'
import { ChevronRight, MessageCircleQuestion, X } from 'lucide-react-native'
import { WorkingRing } from '../../../../agents/presentation/AgentStateDot'
import {
  workerActivityBadgeLabel,
  type WorkerActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import { Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'
import { paperText, zoomedText } from './mobile-native-chat-message-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

const ICON = 16
const TABULAR = { fontVariant: ['tabular-nums'] } as const
const CHEVRON_OPEN = { transform: [{ rotate: '90deg' }] } as const

/** The row words' type, for a part drawn beside them such as an action that reads as words. */
export function mobileNativeChatEventRowType(fontScale: number) {
  return paperText('footnote', fontScale)
}

export type MobileNativeChatEventBadge = WorkerActivityBadge | 'running' | 'failed'

/** The row's 16pt mark with its state in a badge at the bottom right: a spinner while it runs, a red ✕ when it failed. */
export function MobileNativeChatEventIcon({
  children,
  badge,
  wide = false
}: {
  children: ReactNode
  badge?: MobileNativeChatEventBadge | null
  wide?: boolean
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <View
      className={
        wide ? 'h-4 min-w-4 items-center justify-center' : 'size-4 items-center justify-center'
      }
    >
      {children}
      {badge ? (
        // A mark's state badge, cut out of the canvas; below Paper's badge sizes, as the mark is.
        <View
          className="absolute -right-1 -bottom-1 size-2.5 items-center justify-center rounded-full bg-background"
          testID={`event-badge-${badge}`}
          aria-hidden
        >
          {badge === 'running' || badge === 'working' ? (
            <WorkingRing color={colors.warning} style={SPINNER} />
          ) : badge === 'idle' ? (
            <View className="rounded-full border-muted-foreground" style={SPINNER} />
          ) : badge === 'coordinator' ? (
            <MessageCircleQuestion size={8} color={colors.mutedForeground} strokeWidth={2} />
          ) : (
            <View className="size-2 items-center justify-center rounded-full bg-danger">
              <X size={6} color={colors.brandForeground} strokeWidth={4} />
            </View>
          )}
        </View>
      ) : null}
    </View>
  )
}

/**
 * One status line in a phone chat: icon · words · action, then chevron and time, all always shown (nothing
 * hovers on a phone). With details the whole row is the button that opens them below, in a quiet fill;
 * the action sits above that button as its own. Its open state lives in the transcript's disclosure store.
 */
export function MobileNativeChatEventRow({
  icon,
  wideIcon = false,
  badge,
  children,
  label,
  action,
  timestamp,
  details,
  disclosureKey,
  fontScale,
  onLongPress,
  wordsLines = 1,
  subtitle,
  testID
}: {
  icon: ReactNode
  /** True when `icon` is a multi-icon stack wider than a single 16pt mark. */
  wideIcon?: boolean
  /** Its state on the mark; VoiceOver hears it with the row's words. */
  badge?: MobileNativeChatEventBadge | null
  /** The row's words: the name in primary text, the rest muted; given whether its details are open. */
  children: ReactNode | ((open: boolean) => ReactNode)
  /** The words as plain text: the row button's name, with the time. */
  label: string
  /** Right after the words, such as an open button. */
  action?: ReactNode
  timestamp?: number | null
  details?: ReactNode
  /** Where the transcript remembers whether this row's details are open. */
  disclosureKey?: string
  fontScale: number
  onLongPress?: () => void
  /** Lines the words may take; 0 lets a summary whose facts must all show wrap freely. */
  wordsLines?: number
  /** A second line under the words, always shown; the action then sits at the row's end. */
  subtitle?: ReactNode
  testID?: string
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const state =
    badge === 'running'
      ? t('chat.eventRow.running', 'Running')
      : badge === 'failed'
        ? t('chat.eventRow.failed', 'Failed')
        : badge
          ? workerActivityBadgeLabel(badge, t)
          : null
  const [open, setOpen] = useMobileNativeChatDisclosure(disclosureKey, false)
  const time = useMobileNativeChatMessageTimeLabel(timestamp)
  const toggles = details !== undefined && details !== null && details !== false
  const line = { height: mobileNativeChatEventRowType(fontScale).lineHeight }
  return (
    <View testID={testID}>
      <View className="relative flex-row items-start gap-2">
        {toggles ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[label, state, time?.full].filter(Boolean).join(', ')}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            onLongPress={onLongPress}
            className="absolute -inset-1 rounded-sm"
            style={({ pressed }) => pressed && { backgroundColor: colors.fillPressed }}
          />
        ) : null}
        {/* A row with no button says its state on its mark, read just before its words. The
            transcript's 24 pt glyph slot; with the row's 8 pt gap its words start 8 past it. */}
        <View
          pointerEvents="none"
          accessible={!toggles && state !== null}
          accessibilityLabel={!toggles && state ? state : undefined}
          className="w-6 shrink-0 items-center justify-center"
          style={line}
        >
          <MobileNativeChatEventIcon badge={badge} wide={wideIcon}>
            {icon}
          </MobileNativeChatEventIcon>
        </View>
        {/* box-none keeps a subtitle's own buttons tappable over the row's button. */}
        <View pointerEvents="box-none" className={subtitle ? 'min-w-0 flex-1' : 'min-w-0 shrink'}>
          <Text
            pointerEvents={toggles ? 'none' : 'auto'}
            numberOfLines={wordsLines}
            variant="footnote"
            tone="muted"
            style={zoomedText('footnote', fontScale)}
          >
            {typeof children === 'function' ? children(toggles && open) : children}
          </Text>
          {subtitle}
        </View>
        {action ? (
          // Centred on the words and their subtitle, past the stack's minimum gap.
          <View
            className={subtitle ? 'ml-0.5 shrink-0 self-center' : 'shrink-0 justify-center'}
            style={subtitle ? undefined : line}
          >
            {action}
          </View>
        ) : null}
        {subtitle ? null : <View pointerEvents="none" className="min-w-2 flex-1" />}
        {toggles ? (
          <View
            pointerEvents="none"
            className={
              subtitle ? 'ml-0.5 shrink-0 justify-center self-center' : 'shrink-0 justify-center'
            }
            style={[subtitle ? undefined : line, open && CHEVRON_OPEN]}
          >
            <ChevronRight size={ICON} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
          </View>
        ) : null}
        {time ? (
          <Text
            pointerEvents="none"
            variant="caption"
            tone="muted"
            className="shrink-0"
            style={[TABULAR, zoomedText('caption', fontScale)]}
          >
            {time.short}
          </Text>
        ) : null}
      </View>
      {toggles && open ? (
        // Indented under the words, on the transcript's text column, in the quietest fill.
        <View className="mt-0.5 mb-1 ml-8 gap-1 rounded-md bg-fill px-2 pt-2 pb-2">{details}</View>
      ) : null}
    </View>
  )
}

/** The name in a row's words. */
export function MobileNativeChatEventName({ children }: { children: ReactNode }) {
  return <Span className="text-foreground">{children}</Span>
}

const SPINNER = { width: 7, height: 7, borderRadius: 999, borderWidth: 1.5 } as const
