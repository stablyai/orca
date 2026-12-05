import { useRef, useState } from 'react'
import { View } from 'react-native'
import { FileClock, Trash2 } from 'lucide-react-native'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { SwipeRowActions } from '../../../components/list/SwipeRowActions'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { MobileStateView } from '../../../components/feedback/MobileStateView'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { spacing } from '../../../theme/mobile-theme'
import { commentRelativeTime } from '../../../source-control/review/pull-request/comments/pr-comment-relative-time'
import {
  clearTerminalInputHistory,
  removeTerminalInputHistoryEntry,
  useTerminalInputHistory,
  type TerminalInputHistoryEntry
} from '../../history/terminal-input-history'

/** Past dictation and sent chat messages; a tap sends one to the terminal as a paste. */
export function MobileTerminalHistorySheet({
  visible,
  canSend,
  onClose,
  onSend
}: {
  visible: boolean
  /** Entries can't be picked while the terminal can't take input. */
  canSend: boolean
  onClose: () => void
  onSend: (text: string) => void
}) {
  const t = useMobileTranslation()
  const sendAfterCloseRef = useRef<string | null>(null)
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      // The terminal takes the text once the sheet is gone, so focus and the keyboard return first.
      onAfterClose={() => {
        const text = sendAfterCloseRef.current
        sendAfterCloseRef.current = null
        if (text !== null) {
          onSend(text)
        }
      }}
      dragContentToDismiss
    >
      {/* A closed drawer renders nothing, so each opening reads what other screens saved since. */}
      <HistoryContent
        t={t}
        canSend={canSend}
        onPick={(text) => {
          sendAfterCloseRef.current = text
          onClose()
        }}
      />
    </BottomDrawer>
  )
}

function HistoryContent({
  t,
  canSend,
  onPick
}: {
  t: ReturnType<typeof useMobileTranslation>
  canSend: boolean
  onPick: (text: string) => void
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
                    title={entry.text}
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
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  list: {
    gap: spacing.lg,
    paddingBottom: spacing.lg
  }
}))
