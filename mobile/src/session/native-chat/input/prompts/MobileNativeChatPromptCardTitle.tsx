import { createContext, useContext, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, Pressable, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ASK_CLASS } from './MobileNativeChatAsk.styles'

/** Who asks and how many wait, for a card a room shows on behalf of one of several agents. */
export type MobileNativeChatPromptCardHeader = {
  asker?: { face: ReactNode; name: string }
  /** "1 of 2"; pressing it opens the picker of the others. */
  queue?: { position: number; total: number; onPress: () => void }
}

export const MobileNativeChatPromptCardHeaderContext =
  createContext<MobileNativeChatPromptCardHeader | null>(null)

/** The card's glyph and title, under its asker line when a room passes one. */
export function MobileNativeChatPromptCardTitle({
  icon,
  children
}: {
  icon: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <>
      <PromptCardAskerLine />
      <View className={ASK_CLASS.titleRow}>
        <View className={ASK_CLASS.titleMark}>{icon}</View>
        <View className="flex-1">{children}</View>
      </View>
    </>
  )
}

function PromptCardAskerLine(): React.JSX.Element | null {
  const header = useContext(MobileNativeChatPromptCardHeaderContext)
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { asker, queue } = header ?? {}
  if (!asker && !queue) {
    return null
  }
  return (
    <View className="min-h-8 flex-row items-center gap-3 px-4">
      {asker ? (
        <>
          <View className="size-5 items-center justify-center">{asker.face}</View>
          <Text variant="subhead" tone="muted" numberOfLines={1} className="shrink">
            {t('chat.promptCard.asks', '{{name}} asks', { name: asker.name })}
          </Text>
        </>
      ) : null}
      {queue ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.promptCard.queueLabel', '{{position}} of {{total}} waiting', {
            position: queue.position,
            total: queue.total
          })}
          onPress={queue.onPress}
          // 44 tall to the touch inside the 32 pt line.
          className="-my-1.5 ml-auto min-h-11 flex-row items-center gap-1 active:opacity-85"
        >
          <Text variant="subhead" tone="muted" className="shrink tabular-nums">
            {t('chat.promptCard.queue', '{{position}} of {{total}}', {
              position: queue.position,
              total: queue.total
            })}
          </Text>
          <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
        </Pressable>
      ) : null}
    </View>
  )
}

/** The card's way out: Not now folds it for later (or skips a question nobody waits on); a card that
 *  can't fold offers its cancel as Stop, since that ends the agent's turn. */
export function MobileNativeChatPromptCardNotNow({
  onFold,
  onCancel,
  cancelStops,
  pending,
  disabled
}: {
  onFold?: () => void
  onCancel?: () => void
  /** The cancel ends the turn, rather than skipping a question the agent isn't waiting on. */
  cancelStops: boolean
  pending: boolean
  disabled: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const press = onFold ?? onCancel
  if (!press) {
    return null
  }
  const stops = !onFold && cancelStops
  return (
    // Stop ends the agent's turn, so it reads as the destructive action it is.
    <Button
      label={stops ? t('chat.promptCard.stop', 'Stop') : t('chat.ask.notNow', 'Not now')}
      accessibilityLabel={stops ? t('chat.stopButton.stopAgent', 'Stop the agent') : undefined}
      variant={stops ? 'destructive' : 'secondary'}
      loading={pending}
      disabled={disabled}
      onPress={press}
      className="shrink"
    />
  )
}

/** Send, Next or Skip: the card's one primary; Skip moves on without an answer, so it is secondary. */
export function MobileNativeChatPromptCardSend({
  label,
  pending,
  disabled,
  onPress,
  skips,
  alone
}: {
  label: string
  pending: boolean
  disabled: boolean
  onPress: () => void
  /** Skip moves on without an answer: the soft button, not the filled one. */
  skips: boolean
  /** Nothing sits before it in the bar. */
  alone: boolean
}): React.JSX.Element {
  return (
    <Button
      label={label}
      variant={skips ? 'secondary' : 'primary'}
      loading={pending}
      disabled={disabled}
      onPress={onPress}
      // Stays at the bar's end when nothing sits before it.
      className={cn('shrink', alone && 'ml-auto')}
    />
  )
}
