import { use, useEffect, useRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { Check, Copy, Pencil, Play, Trash2, type LucideIcon } from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import { getQuickCommandDisplayPreview } from './quick-commands'
import {
  getTerminalQuickCommandBody,
  isTerminalAgentQuickCommand as isAgentQuickCommand
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ListRowSeparatorContext } from '../../ui/components/ListRow'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'

type QuickCommandRowProps = {
  command: TerminalQuickCommand
  onLaunch: (command: TerminalQuickCommand) => void
  onEdit: (command: TerminalQuickCommand) => void
  onDelete: (command: TerminalQuickCommand) => void
  disabled: boolean
}

type CopyFeedback = {
  body: string
  status: 'copied' | 'failed'
}

export function QuickCommandRow({
  command,
  onLaunch,
  onEdit,
  onDelete,
  disabled
}: QuickCommandRowProps) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const isAgent = isAgentQuickCommand(command)
  const body = getTerminalQuickCommandBody(command)
  const canCopy = body.trim().length > 0
  // Why: key feedback to the copied body so a prop change drops stale labels
  // without setState-in-effect (react-doctor no-adjust-state-on-prop-change).
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null)
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  const copyStatus: 'idle' | 'copied' | 'failed' =
    feedback != null && feedback.body === body ? feedback.status : 'idle'

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyResetTimerRef.current) {
        clearTimeout(copyResetTimerRef.current)
      }
    }
  }, [])

  // Drop any pending reset timer when the body changes; display status is already idle.
  useEffect(() => {
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current)
      copyResetTimerRef.current = null
    }
  }, [body])

  const handleCopy = async (): Promise<void> => {
    if (!canCopy || disabled) {
      return
    }
    try {
      await clipboard.writeText(body)
      if (!mountedRef.current) {
        return
      }
      setFeedback({ body, status: 'copied' })
    } catch {
      // Ignore late refusal after unmount; there is no row left to explain the haptic.
      if (!mountedRef.current) {
        return
      }
      triggerError()
      setFeedback({ body, status: 'failed' })
    }
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current)
    }
    copyResetTimerRef.current = setTimeout(() => {
      copyResetTimerRef.current = null
      if (mountedRef.current) {
        setFeedback(null)
      }
    }, 1500)
  }

  const copyDisabled = disabled || !canCopy
  const copyLabel =
    copyStatus === 'copied'
      ? t('common.copied', 'Copied')
      : copyStatus === 'failed'
        ? t('session.quickCommandRow.copyFailed', "Couldn't copy")
        : canCopy
          ? t('session.quickCommandRow.copyCommand', 'Copy {{label}}', { label: command.label })
          : t('session.quickCommandRow.nothingToCopy', 'Nothing to copy')
  const copyIconColor =
    copyStatus === 'copied'
      ? colors.successText
      : copyStatus === 'failed'
        ? colors.dangerText
        : copyDisabled
          ? colors.faintForeground
          : colors.mutedForeground

  // Paper's list row (40 tile, headline over subhead) with its row actions trailing.
  return (
    <View>
      <View className="flex-row items-center pr-1">
        <Pressable
          className="min-w-0 flex-1"
          disabled={disabled}
          onPress={() => onLaunch(command)}
          accessibilityRole="button"
          accessibilityLabel={t('session.quickCommandRow.runCommand', 'Run {{label}}', {
            label: command.label
          })}
        >
          {({ pressed }) => (
            <MotionSurface
              className="flex-row items-center gap-3 py-3 pl-4"
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <View className="size-10 items-center justify-center rounded-md bg-fill">
                {isAgent ? (
                  <MobileAgentIcon agentId={command.agent} size={20} />
                ) : (
                  <Icon
                    icon={Play}
                    size={20}
                    color={disabled ? colors.faintForeground : colors.foreground}
                  />
                )}
              </View>
              <View className="min-w-0 flex-1">
                <Text variant="headline" tone={disabled ? 'faint' : 'foreground'} numberOfLines={1}>
                  {command.label}
                </Text>
                <Text
                  variant={isAgent ? 'subhead' : 'mono'}
                  tone={disabled ? 'faint' : 'muted'}
                  numberOfLines={1}
                >
                  {getQuickCommandDisplayPreview(command)}
                </Text>
              </View>
            </MotionSurface>
          )}
        </Pressable>
        <RowAction
          icon={copyStatus === 'copied' ? Check : Copy}
          color={copyIconColor}
          disabled={copyDisabled}
          onPress={() => void handleCopy()}
          accessibilityLabel={copyLabel}
          accessibilityRole="button"
        />
        <RowAction
          icon={Pencil}
          color={disabled ? colors.faintForeground : colors.mutedForeground}
          disabled={disabled}
          onPress={() => onEdit(command)}
          accessibilityLabel={t('session.quickCommandRow.editCommand', 'Edit {{label}}', {
            label: command.label
          })}
        />
        <RowAction
          icon={Trash2}
          color={disabled ? colors.faintForeground : colors.dangerText}
          disabled={disabled}
          onPress={() => onDelete(command)}
          accessibilityLabel={t('session.quickCommandRow.deleteCommand', 'Delete {{label}}', {
            label: command.label
          })}
        />
      </View>
      {/* Paper's hairline, inset to where the text starts after the 40 tile. */}
      {separator ? (
        <View className="pl-17">
          <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
        </View>
      ) : null}
    </View>
  )
}

// A 44 plain icon button (IconButton's look) with a 20 icon in the row's colour for its state.
function RowAction({
  icon,
  color,
  disabled,
  onPress,
  accessibilityLabel,
  accessibilityRole
}: {
  icon: LucideIcon
  color: string
  disabled: boolean
  onPress: () => void
  accessibilityLabel: string
  accessibilityRole?: 'button'
}) {
  const colors = useUiColors()
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityRole ? { disabled } : undefined}
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-11 items-center justify-center rounded-full"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Icon icon={icon} size={20} color={color} />
        </MotionSurface>
      )}
    </Pressable>
  )
}
