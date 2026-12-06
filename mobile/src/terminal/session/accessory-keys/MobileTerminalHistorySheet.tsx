import { use, useRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { FileClock, Trash2 } from 'lucide-react-native'
import { SwipeRowActions } from '../../../components/list/SwipeRowActions'
import { SheetHeader as BackSheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Button } from '../../../ui/components/Button'
import { EmptyState } from '../../../ui/components/EmptyState'
import { ListRow, ListRowSeparatorContext } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { Text } from '../../../ui/components/Text'
import { MotionSurface, Pressable, ScrollView, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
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
  const close = () => {
    sendAfterCloseRef.current = null
    onClose()
  }
  return (
    <Sheet
      visible={visible}
      // Up to 50 entries; the medium half would show only a few.
      detent="large"
      header={
        pendingMultiline !== null ? (
          // Not in Paper: a page pushed inside the sheet keeps the back chevron.
          <BackSheetHeader
            title={t('session.terminalHistory.multilineConfirmTitle', 'Send multiline entry?')}
            onBack={{
              label: t('common.back', 'Back'),
              onPress: () => {
                sendAfterCloseRef.current = null
                setPendingMultiline(null)
              }
            }}
          />
        ) : (
          <SheetHeader
            kind="picker"
            title={t('session.terminalHistory.title', 'History')}
            onClose={close}
            closeLabel={t('common.close', 'Close')}
          />
        )
      }
      onClose={close}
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
    >
      {/* A closed drawer renders nothing, so each opening reads what other screens saved since. */}
      <HistoryContent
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
    </Sheet>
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
  const colors = useUiColors()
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
  if (pendingMultiline !== null) {
    return (
      <View ref={keepsKeyboard}>
        <HistoryMultilineConfirm
          t={t}
          text={pendingMultiline}
          canSend={canSend}
          onCancel={onCancelMultiline}
          onConfirm={onConfirmMultiline}
        />
      </View>
    )
  }
  return (
    <View ref={keepsKeyboard} className="pb-4">
      <Text variant="footnote" tone="muted" className="px-4 pt-2">
        {t('session.terminalHistory.subtitle', 'Tap an entry to send it directly to the terminal.')}
      </Text>
      {entries.length === 0 ? (
        <EmptyState
          icon={FileClock}
          title={t('session.terminalHistory.emptyTitle', 'No history yet')}
          body={t(
            'session.terminalHistory.emptyMessage',
            'Dictation and sent chat messages will appear here.'
          )}
          className="py-12"
        />
      ) : (
        <>
          <ListSection variant="plain">
            {entries.map((entry) => (
              <SwipeRowActions
                key={entry.id}
                trailing={{
                  label: t('session.terminalHistory.delete', 'Delete'),
                  accessibilityLabel: t('session.terminalHistory.deleteEntry', 'Delete entry'),
                  icon: Trash2,
                  background: colors.danger,
                  foreground: colors.brandForeground,
                  onPress: () => void removeTerminalInputHistoryEntry(entry.id).catch(() => {})
                }}
              >
                {(guardPress) => (
                  <HistoryEntryRow
                    title={formatTerminalHistoryPreviewText(entry.text)}
                    subtitle={meta(entry)}
                    disabled={!canSend}
                    onPress={guardPress(() => onPick(entry.text))}
                  />
                )}
              </SwipeRowActions>
            ))}
          </ListSection>
          {/* Its own row under the list, so the hint stays whole. */}
          <ListSection variant="plain">
            <ListRow
              title={t('session.terminalHistory.clear', 'Clear history')}
              tone="destructive"
              onPress={() => void clearTerminalInputHistory().catch(() => {})}
            />
          </ListSection>
        </>
      )}
    </View>
  )
}

// Paper's two-line ListRow, except the entry may take two lines so a long one stays readable.
function HistoryEntryRow({
  title,
  subtitle,
  disabled,
  onPress
}: {
  title: string
  subtitle: string
  disabled: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
      >
        {({ pressed }) => (
          <MotionSurface className="px-4 py-3" style={pressFillStyle(pressed, colors.fillPressed)}>
            <Text variant="headline" tone={disabled ? 'faint' : 'foreground'} numberOfLines={2}>
              {title}
            </Text>
            <Text variant="subhead" tone={disabled ? 'faint' : 'muted'} numberOfLines={1}>
              {subtitle}
            </Text>
          </MotionSurface>
        )}
      </Pressable>
      {separator ? (
        <View className="pl-4">
          <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
        </View>
      ) : null}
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
  const previewText = formatTerminalHistoryPreviewText(text)
  const trailingBreak = hasTrailingTerminalHistoryLineBreak(text)
  return (
    <View className="gap-3 px-4 pt-2 pb-4">
      <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite" aria-live="polite">
        {t(
          'session.terminalHistory.multilineConfirmMessage',
          'This terminal may treat each line break as Enter and run lines as separate commands.'
        )}
      </Text>
      <View className="rounded-lg bg-card p-3">
        <ScrollView
          className="max-h-60"
          nestedScrollEnabled
          showsVerticalScrollIndicator
          keyboardShouldPersistTaps="always"
        >
          <Text variant="mono" selectable>
            {previewText}
          </Text>
        </ScrollView>
      </View>
      {trailingBreak ? (
        <Text variant="footnote" tone="warning">
          {t(
            'session.terminalHistory.multilineTrailingBreak',
            'Ends with a line break, which may press Enter.'
          )}
        </Text>
      ) : null}
      <View className="gap-2 pt-1">
        <Button
          label={t('session.terminalHistory.multilineConfirmAction', 'Send anyway')}
          size="lg"
          disabled={!canSend}
          onPress={onConfirm}
        />
        <Button
          label={t('common.cancel', 'Cancel')}
          variant="secondary"
          size="lg"
          onPress={onCancel}
        />
      </View>
    </View>
  )
}
