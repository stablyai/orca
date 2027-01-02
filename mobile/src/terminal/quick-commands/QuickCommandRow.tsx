import { useEffect, useRef, useState } from 'react'
import { View, Text, Pressable, StyleSheet } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { Check, Copy, Pencil, Play } from 'lucide-react-native'
import { spacing, typography, type } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { LIST_LEADING_INSET, LIST_LEADING_SLOT } from '../../components/list/ListGroup'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { getQuickCommandDisplayPreview } from './quick-commands'
import {
  getTerminalQuickCommandBody,
  isTerminalAgentQuickCommand as isAgentQuickCommand
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type QuickCommandRowProps = {
  command: TerminalQuickCommand
  first: boolean
  onLaunch: (command: TerminalQuickCommand) => void
  onEdit: (command: TerminalQuickCommand) => void
  disabled: boolean
}

type CopyFeedback = {
  body: string
  status: 'copied' | 'failed'
}

export function QuickCommandRow({
  command,
  first,
  onLaunch,
  onEdit,
  disabled
}: QuickCommandRowProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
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
      ? colors.statusGreen
      : copyStatus === 'failed'
        ? colors.statusRed
        : colors.textSecondary

  return (
    <View style={[styles.row, disabled && styles.disabled]}>
      {first ? null : <View style={styles.separator} />}
      <Pressable
        style={({ pressed }) => [styles.rowMain, pressed && !disabled && styles.pressed]}
        disabled={disabled}
        onPress={() => onLaunch(command)}
        accessibilityRole="button"
        accessibilityLabel={t('session.quickCommandRow.runCommand', 'Run {{label}}', {
          label: command.label
        })}
      >
        <View style={styles.rowIcon}>
          {isAgent ? (
            <MobileAgentIcon agentId={command.agent} size={20} />
          ) : (
            <Play size={18} color={colors.textPrimary} fill={colors.textPrimary} />
          )}
        </View>
        <View style={styles.rowText}>
          <Text style={styles.rowLabel} numberOfLines={1}>
            {command.label}
          </Text>
          <Text style={[styles.rowPreview, !isAgent && styles.mono]} numberOfLines={1}>
            {getQuickCommandDisplayPreview(command)}
          </Text>
        </View>
      </Pressable>
      <Pressable
        style={({ pressed }) => [
          styles.rowAction,
          // Why: row already dims when `disabled`; only dim again for empty body.
          !canCopy && styles.disabled,
          pressed && !copyDisabled && styles.pressed
        ]}
        disabled={copyDisabled}
        onPress={() => void handleCopy()}
        accessibilityRole="button"
        accessibilityLabel={copyLabel}
        accessibilityState={{ disabled: copyDisabled }}
      >
        {copyStatus === 'copied' ? (
          <Check size={15} color={copyIconColor} />
        ) : (
          <Copy size={15} color={copyIconColor} />
        )}
      </Pressable>
      <Pressable
        style={({ pressed }) => [styles.rowAction, pressed && !disabled && styles.pressed]}
        disabled={disabled}
        onPress={() => onEdit(command)}
        accessibilityRole="button"
        accessibilityLabel={t('session.quickCommandRow.editCommand', 'Edit {{label}}', {
          label: command.label
        })}
      >
        <Pencil size={15} color={colors.textSecondary} />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pressed: { backgroundColor: colors.translucentFill },
  disabled: { opacity: 0.45 },
  row: { flexDirection: 'row', alignItems: 'center' },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 60,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    minWidth: 0
  },
  rowIcon: { width: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  separator: {
    position: 'absolute',
    top: 0,
    left: LIST_LEADING_INSET,
    right: spacing.lg,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...type.rowTitle, color: colors.textPrimary },
  rowPreview: { ...type.rowSubtitle, color: colors.textSecondary },
  mono: { fontFamily: typography.monoFamily },
  rowAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }
}))
