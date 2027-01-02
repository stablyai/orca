import { useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { FileClock, Trash2 } from 'lucide-react-native'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { ReadFirst } from '../../../components/bottom-drawer/ReadFirst'
import { useHoldTaps } from '../../../components/bottom-drawer/second-tap-guard'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { SwipeRowActions } from '../../../components/list/SwipeRowActions'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { MobileStateView } from '../../../components/feedback/MobileStateView'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../../components/sheets/SheetSecondaryButton'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { commentRelativeTime } from '../../../source-control/review/pull-request/comments/pr-comment-relative-time'
import {
  clearTerminalInputHistory,
  removeTerminalInputHistoryEntry,
  useTerminalInputHistory,
  type TerminalInputHistoryEntry
} from '../../history/terminal-input-history'
import {
  formatTerminalHistoryPreviewText,
  hasTrailingTerminalHistoryLineBreak,
  requiresUnbracketedMultilineConfirm,
  type TerminalHistorySendOptions
} from './send-terminal-history-text'

type QueuedHistorySend = {
  readonly text: string
  readonly confirmedUnbracketedHandle?: string | null
}

type PendingMultilineReview = {
  readonly text: string
  readonly handle: string | null
}

/** Past dictation and sent chat messages; a tap sends one to the terminal as a paste. */
export function MobileTerminalHistorySheet({
  visible,
  activeHandle,
  canSend,
  isBracketedPaste,
  onClose,
  onSend
}: {
  visible: boolean
  activeHandle: string | null
  /** Entries can't be picked while the terminal can't take input. */
  canSend: boolean
  /** Read on tap (not render) so ref-backed PTY modes are always current and React Compiler safe. */
  isBracketedPaste: () => boolean
  onClose: () => void
  onSend: (text: string, options?: TerminalHistorySendOptions) => void
}) {
  const t = useMobileTranslation()
  const sendAfterCloseRef = useRef<QueuedHistorySend | null>(null)
  const [pendingMultiline, setPendingMultiline] = useState<PendingMultilineReview | null>(null)
  const [wasVisible, setWasVisible] = useState(visible)
  // Reopening mid-close must land on the History list rather than a previous confirm view.
  if (visible !== wasVisible) {
    setWasVisible(visible)
    if (visible && pendingMultiline !== null) {
      setPendingMultiline(null)
    }
  }
  return (
    <BottomDrawer
      visible={visible}
      onClose={() => {
        sendAfterCloseRef.current = null
        onClose()
      }}
      // The terminal takes the text once the sheet is gone, so focus and the keyboard return first.
      onAfterClose={() => {
        const pending = sendAfterCloseRef.current
        sendAfterCloseRef.current = null
        setPendingMultiline(null)
        if (pending !== null) {
          onSend(pending.text, {
            confirmedUnbracketedHandle: pending.confirmedUnbracketedHandle
          })
        }
      }}
      dragContentToDismiss
      scrollResetKey={pendingMultiline !== null ? 'confirm' : null}
    >
      {/* A closed drawer renders nothing, so each opening reads what other screens saved since. */}
      <HistoryContent
        key={pendingMultiline ? 'confirm' : 'list'}
        t={t}
        canSend={canSend}
        pendingMultiline={pendingMultiline?.text ?? null}
        onPick={(text) => {
          if (!canSend) {
            return
          }
          if (requiresUnbracketedMultilineConfirm(text, isBracketedPaste())) {
            sendAfterCloseRef.current = null
            setPendingMultiline({ text, handle: activeHandle })
            return
          }
          sendAfterCloseRef.current = { text }
          onClose()
        }}
        onCancelMultiline={() => {
          sendAfterCloseRef.current = null
          setPendingMultiline(null)
        }}
        onConfirmMultiline={() => {
          if (!canSend || pendingMultiline === null) {
            return
          }
          sendAfterCloseRef.current = {
            text: pendingMultiline.text,
            confirmedUnbracketedHandle: pendingMultiline.handle
          }
          onClose()
        }}
      />
    </BottomDrawer>
  )
}

function HistoryContent({
  t,
  canSend,
  pendingMultiline,
  onPick,
  onCancelMultiline,
  onConfirmMultiline
}: {
  t: ReturnType<typeof useMobileTranslation>
  canSend: boolean
  pendingMultiline: string | null
  onPick: (text: string) => void
  onCancelMultiline: () => void
  onConfirmMultiline: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const entries = useTerminalInputHistory()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // Ages are read once per opening; the content remounts each time.
  const [now] = useState(() => Date.now())
  const meta = (entry: TerminalInputHistoryEntry) => {
    const source =
      entry.source === 'dictation'
        ? t('session.terminalHistory.dictation', 'Dictation')
        : t('session.terminalHistory.chat', 'Chat')
    const when = commentRelativeTime(new Date(entry.at).toISOString(), now, t)
    return when ? `${source} · ${when}` : source
  }
  return (
    <View ref={keepsKeyboard}>
      {pendingMultiline !== null ? (
        <HistoryMultilineConfirm
          t={t}
          text={pendingMultiline}
          canSend={canSend}
          onCancel={onCancelMultiline}
          onConfirm={onConfirmMultiline}
        />
      ) : (
        <>
          <SheetHeader
            title={t('session.terminalHistory.title', 'History')}
            subtitle={t(
              'session.terminalHistory.subtitle',
              'Tap an entry to send it directly to the terminal.'
            )}
          />
          {entries.length === 0 ? (
            <MobileStateView
              icon={FileClock}
              title={t('session.terminalHistory.emptyTitle', 'No history yet')}
              message={t(
                'session.terminalHistory.emptyMessage',
                'Dictation and sent chat messages will appear here.'
              )}
            />
          ) : (
            <View style={styles.list}>
              <ListGroup>
                {entries.map((entry) => (
                  <SwipeRowActions
                    key={entry.id}
                    trailing={{
                      label: t('session.terminalHistory.delete', 'Delete'),
                      accessibilityLabel: t('session.terminalHistory.deleteEntry', 'Delete entry'),
                      icon: Trash2,
                      background: colors.statusRed,
                      foreground: colors.onStatusRed,
                      onPress: () => void removeTerminalInputHistoryEntry(entry.id).catch(() => {})
                    }}
                  >
                    {(guardPress) => (
                      <ListRow
                        title={formatTerminalHistoryPreviewText(entry.text)}
                        wrapTitle
                        titleLines={2}
                        subtitle={meta(entry)}
                        emphasis="content"
                        accessibilityRole="button"
                        disabled={!canSend}
                        onPress={guardPress(() => onPick(entry.text))}
                      />
                    )}
                  </SwipeRowActions>
                ))}
              </ListGroup>
              {/* Its own row under the list, so the header keeps the whole hint. */}
              <ListGroup>
                <ListRow
                  title={t('session.terminalHistory.clear', 'Clear history')}
                  destructive
                  onPress={() => void clearTerminalInputHistory().catch(() => {})}
                />
              </ListGroup>
            </View>
          )}
        </>
      )}
    </View>
  )
}

function HistoryMultilineConfirm({
  t,
  text,
  canSend,
  onCancel,
  onConfirm
}: {
  t: ReturnType<typeof useMobileTranslation>
  text: string
  canSend: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const previewText = formatTerminalHistoryPreviewText(text)
  const trailingBreak = hasTrailingTerminalHistoryLineBreak(text)
  const holdTaps = useHoldTaps()
  const cancel = () => {
    holdTaps()
    onCancel()
  }
  return (
    <View style={styles.confirm}>
      <SheetHeader
        title={t('session.terminalHistory.multilineConfirmTitle', 'Send multiline entry?')}
        onBack={{ label: t('common.back', 'Back'), onPress: cancel }}
      />
      <Text style={styles.confirmMessage} accessibilityLiveRegion="polite" aria-live="polite">
        {t(
          'session.terminalHistory.multilineConfirmMessage',
          'This terminal may treat each line break as Enter and run lines as separate commands.'
        )}
      </Text>
      <View style={styles.previewBox}>
        <ScrollView
          style={styles.previewScroll}
          nestedScrollEnabled
          showsVerticalScrollIndicator
          keyboardShouldPersistTaps="always"
        >
          <Text style={styles.previewText} selectable>
            {previewText}
          </Text>
        </ScrollView>
      </View>
      {trailingBreak ? (
        <Text style={styles.trailingNote}>
          {t(
            'session.terminalHistory.multilineTrailingBreak',
            'Ends with a line break, which may press Enter.'
          )}
        </Text>
      ) : null}
      <ReadFirst style={styles.confirmActions}>
        <SheetPrimaryButton
          label={t('session.terminalHistory.multilineConfirmAction', 'Send anyway')}
          disabled={!canSend}
          onPress={() => {
            holdTaps()
            onConfirm()
          }}
        />
        <SheetSecondaryButton label={t('common.cancel', 'Cancel')} onPress={cancel} />
      </ReadFirst>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  list: {
    gap: spacing.lg,
    paddingBottom: spacing.lg
  },
  confirm: {
    gap: spacing.md,
    paddingBottom: spacing.lg
  },
  confirmMessage: {
    ...type.footnote,
    color: colors.textSecondary,
    paddingHorizontal: spacing.xs
  },
  previewBox: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    padding: spacing.md
  },
  previewScroll: {
    maxHeight: 240
  },
  previewText: {
    ...type.code,
    color: colors.textPrimary
  },
  trailingNote: {
    ...type.footnote,
    color: colors.statusAmberText,
    paddingHorizontal: spacing.xs
  },
  confirmActions: {
    gap: spacing.xs,
    paddingTop: spacing.xs
  }
}))
