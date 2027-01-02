import type { MobileSessionGroups } from '../mobile-session-groups'
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { ChevronRight } from 'lucide-react-native'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { AutoHeight, Presence } from '../../components/motion/AutoHeight'
import { CONTENT_RESIZE_MS } from '../../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { noteRowsMoving } from '../../platform/repeat-tap'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  buildMobileSessionTabRow,
  groupMobileSessionSplitTabs,
  mobileSessionSplitDefaultPane,
  type MobileSessionTabEntry,
  type MobileSessionTabGroup,
  type MobileSessionTabRow,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import {
  finishedMobileSessionTabs,
  placeMobileSessionTabEntries
} from './mobile-session-tabs-sheet-sections'
import { SidebarSplitRow, SidebarTabRow } from './MobileSessionSidebarTabRows'
import {
  mobileSessionTabStopPrompt,
  type MobileSessionTabStop
} from './MobileSessionTabStopConfirm'
import { SidebarLabel, sidebarRowStylesSheet } from './MobileSessionSidebarRow'

const GROUP_ORDER: readonly MobileSessionTabGroup[] = ['needs-you', 'working', 'other']

type Entry = MobileSessionTabEntry<MobileSessionTabRow>

/** Every tab in the workspace, what needs you first; tap one to go there, × to close it (a bot's Home has none). */
// Memoized: a session update that leaves the tabs alone redraws the sidebar's shell, not every row.
export const MobileSessionSidebarTabs = memo(function MobileSessionSidebarTabs({
  activeSessionTabId,
  askAboutUnsavedNote,
  handleCloseSessionTab,
  tabs,
  now,
  frozen,
  wrapTitles,
  onPick,
  onStopTabs,
  keepsRunningOnClose,
  holdsUnsent,
  onCurrentLayout
}: {
  activeSessionTabId: MobileSessionGroups['tabState']['activeSessionTabId']
  askAboutUnsavedNote: MobileSessionGroups['closeActions']['askAboutUnsavedNote']
  handleCloseSessionTab: MobileSessionGroups['closeActions']['handleCloseSessionTab']
  tabs: readonly MobileSessionTabSummary[]
  now: number
  /** Rows keep their places while the sidebar is open over the session; a docked column stays live. */
  frozen: boolean
  wrapTitles: boolean
  onPick: (tab: MobileSessionTabSummary['tab']) => void
  /** Asks before a close that needs it. */
  onStopTabs: (stop: MobileSessionTabStop) => void
  /** Chats whose close only hides the tab (the host's `runsForBot`) skip the stop confirm. */
  keepsRunningOnClose: (tab: MobileSessionTabSummary['tab']) => boolean
  /** Tabs with an unsent message ask before it is deleted. */
  holdsUnsent: (tab: MobileSessionTabSummary['tab']) => boolean
  onCurrentLayout: (row: HostInstance) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const rowStyles = useThemedStyles(sidebarRowStylesSheet)
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const rowPress = (pressed: boolean) =>
    pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
  // Why: the preview scans each agent's last message, so only the open sidebar pays for it (STA-15103).
  const rows = useMemo(() => tabs.map((tab) => buildMobileSessionTabRow(tab, t)), [tabs, t])
  const entries = useMemo(() => groupMobileSessionSplitTabs(rows), [rows])
  // Rows hold their section and fold while the sidebar is shown, so none moves under a finger.
  const [placement] = useState(() => placeMobileSessionTabEntries(entries, now, activeSessionTabId))
  const finished = finishedMobileSessionTabs(rows, activeSessionTabId)
  // One group needs no name unless its line carries Close finished; decided on opening, like the rows' places.
  const [namedOnOpen] = useState(finished.length > 1)
  const [olderOpen, setOlderOpen] = useState(false)
  // Rows on their way out: folding shut, then gone while the computer answers; a refusal brings them back.
  const [leaving, setLeaving] = useState<ReadonlyMap<string, 'folding' | 'gone'>>(new Map())
  const closingKeysRef = useRef(new Set<string>())
  const live = frozen ? null : placeMobileSessionTabEntries(entries, now, activeSessionTabId)
  const placed = entries.map((entry) => ({
    entry,
    ...((live ?? placement).get(entry.key) ??
      placeMobileSessionTabEntries([entry], now, activeSessionTabId).get(entry.key)!)
  }))
  const sections = GROUP_ORDER.map((group) => ({
    group,
    entries: placed.filter((item) => item.group === group && !item.older).map((item) => item.entry),
    older: placed.filter((item) => item.group === group && item.older).map((item) => item.entry)
  })).filter((section) => section.entries.length + section.older.length > 0)
  const sectionTitles: Record<MobileSessionTabGroup, string> = {
    'needs-you': t('session.tabsSheet.needsYou', 'Needs you'),
    working: t('session.tabsSheet.working', 'Working'),
    other: t('session.tabsSheet.everythingElse', 'Everything else')
  }

  // The row folds shut first, so the reply removes a row that is already out of sight instead of jumping the list.
  // Closing every pane closes the desktop tab, on hosts old and new.
  const closeRows = useCallback(
    (key: string, closing: readonly MobileSessionTabRow[]) => {
      // A second tap while the row folds would close it twice and report a failure.
      if (closingKeysRef.current.has(key)) {
        return
      }
      // Before the row folds: a note that asks may stay.
      if (closing.some((row) => askAboutUnsavedNote(row.tab))) {
        return
      }
      // Any pane still running asks first, whatever the split's most urgent state says.
      const stop = mobileSessionTabStopPrompt(closing, keepsRunningOnClose, holdsUnsent)
      if (stop) {
        onStopTabs(stop)
        return
      }
      // From now, not from the fold's first frame: a slow phone may drop the row before it has folded.
      noteRowsMoving(CONTENT_RESIZE_MS)
      closingKeysRef.current.add(key)
      const ids = closing.map((row) => row.tab.id)
      const keys = [key, ...ids]
      // Keyed by entry and by every pane, so a split that drops to one pane mid-close stays hidden.
      const setLeavingState = (state: 'folding' | 'gone' | null) =>
        setLeaving((previous) => {
          const next = new Map(previous)
          for (const key of keys) {
            if (state === null) {
              next.delete(key)
            } else {
              next.set(key, state)
            }
          }
          return next
        })
      setLeavingState('folding')
      setTimeout(() => {
        setLeavingState('gone')
        void (async () => {
          for (const row of closing) {
            await handleCloseSessionTab(row.tab, ids)
          }
          setLeavingState(null)
          closingKeysRef.current.delete(key)
        })()
      }, CONTENT_RESIZE_MS)
    },
    [askAboutUnsavedNote, handleCloseSessionTab, holdsUnsent, keepsRunningOnClose, onStopTabs]
  )

  // Only mount Presence/AutoHeight when a row is actually closing so opening the sidebar triggers zero per-row ResizeObservers.
  const present = (key: string, render: (key: string) => React.JSX.Element, entryKey = key) => {
    const state = leaving.get(entryKey) ?? leaving.get(key)
    if (state === 'gone') {
      return []
    }
    const row = render(key)
    if (state === 'folding') {
      return [<FoldOutRow key={key}>{row}</FoldOutRow>]
    }
    return [row]
  }
  const renderTab = (row: MobileSessionTabRow) =>
    present(row.tab.id, (key) => (
      <SidebarTabRow
        key={key}
        row={row}
        wrapTitle={wrapTitles}
        current={row.tab.id === activeSessionTabId}
        onPick={onPick}
        onCurrentLayout={onCurrentLayout}
        closeRows={closeRows}
        t={t}
      />
    ))

  const renderSplit = (entry: Extract<Entry, { kind: 'split' }>) => {
    const { panes } = entry
    const target =
      panes.find((pane) => pane.tab.id === activeSessionTabId) ??
      mobileSessionSplitDefaultPane(panes)
    const splitKey = `split:${entry.key}`
    return [
      ...present(splitKey, (key) => (
        <SidebarSplitRow
          key={key}
          entry={entry}
          target={target}
          splitKey={key}
          onPick={onPick}
          closeRows={closeRows}
          t={t}
          iconColor={colors.textSecondary}
        />
      )),
      ...panes.flatMap((row) =>
        present(
          row.tab.id,
          (key) => (
            <SidebarTabRow
              key={key}
              pane
              row={row}
              wrapTitle={wrapTitles}
              current={row.tab.id === activeSessionTabId}
              onPick={onPick}
              onCurrentLayout={onCurrentLayout}
              iconColor={colors.textMuted}
            />
          ),
          splitKey
        )
      )
    ]
  }
  const renderEntries = (list: readonly Entry[]) =>
    list.flatMap((entry) => (entry.kind === 'tab' ? renderTab(entry.tab) : renderSplit(entry)))

  // Older tabs fold under the section's last row.
  const olderFold = (older: readonly Entry[]) => (
    <View key="older">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: olderOpen }}
        onPress={() => setOlderOpen(!olderOpen)}
      >
        {({ pressed }) => (
          <MotionView style={[rowStyles.quietAction, rowPress(pressed)]}>
            <Text style={rowStyles.quietActionText}>
              {t('session.tabsSheet.olderCount', '{{count}} older', { count: older.length })}
            </Text>
            <DisclosureChevron expanded={olderOpen} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={13} color={colors.textMuted} strokeWidth={2.2} />
            </DisclosureChevron>
          </MotionView>
        )}
      </Pressable>
      <AutoHeight open={olderOpen}>{renderEntries(older)}</AutoHeight>
    </View>
  )

  // On the label, clear of the New tab button. Quiet, not red: it closes only done agents already
  // read, and it asks first.
  const closeFinished = (
    <Pressable
      accessibilityRole="button"
      style={styles.closeFinished}
      onPress={() =>
        onStopTabs({
          tabs: finished.map((row) => row.tab),
          title: '',
          kind: 'finished',
          unsent: finished.some((row) => holdsUnsent(row.tab))
        })
      }
    >
      {({ pressed }) => (
        <MotionView style={[styles.closeFinishedFill, rowPress(pressed)]}>
          <Text style={rowStyles.quietActionText}>
            {t('session.tabsSheet.closeFinished', 'Close finished')}
          </Text>
        </MotionView>
      )}
    </Pressable>
  )

  return (
    <>
      {sections.map((section, index) => (
        <Fragment key={section.group}>
          {sections.length > 1 || (frozen ? namedOnOpen : finished.length > 1) ? (
            <SidebarLabel
              title={
                sections.length > 1
                  ? sectionTitles[section.group]
                  : t('session.tabsSheet.tabs', 'Tabs')
              }
              count={section.entries.length + section.older.length}
              action={index === sections.length - 1 && finished.length > 1 ? closeFinished : null}
            />
          ) : (
            <View style={styles.loneGroup} />
          )}
          {renderEntries(section.entries)}
          {section.older.length > 0 ? olderFold(section.older) : null}
        </Fragment>
      ))}
    </>
  )
})

function FoldOutRow({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true)
  const frameRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
      }
    },
    []
  )
  return (
    <Presence>
      {open ? (
        <View
          onLayout={() => {
            if (frameRef.current === null) {
              frameRef.current = requestAnimationFrame(() => setOpen(false))
            }
          }}
        >
          {children}
        </View>
      ) : null}
    </Presence>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  loneGroup: { height: spacing.lg },
  // Fills the label's band, so the 13 pt line is a full target; its words end under the rows' ×.
  closeFinished: {
    marginLeft: 'auto',
    marginTop: -(spacing.lg + spacing.xs),
    marginBottom: -spacing.xs,
    paddingTop: spacing.lg
  },
  closeFinishedFill: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control
  }
}))
