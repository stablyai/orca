import { glassSurface } from '../../components/glass/glass-surface'
import { useEffect, useState } from 'react'
import { AccessibilityInfo, Platform, Pressable, Text, View, type ViewStyle } from 'react-native'
import { Check, ChevronUp, TriangleAlert, X } from 'lucide-react-native'
import { KeyedBottomDrawer } from '../../components/bottom-drawer/keyed-bottom-drawer'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../components/list/ListGroup'
import { MotionView } from '../../components/motion/css-transition'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ShimmerText } from '../../components/text/ShimmerText'
import {
  createdWorkspaceWarning,
  hostNewWorktreeSessionRoute,
  startedThreadSessionRoute
} from '../../host-new-worktree-session-route'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { workspaceRouteHref } from '../../navigation/workspace-execution-host'
import { ControlSwap } from '../../components/motion/ControlSwap'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useUiTheme } from '../../ui/theme/ui-theme'
import { describeCreateError, newerHostFeature } from '../creation/create-error-words'
import { dismissSentWorkspace, type SentWorkspace } from './sent-workspaces'

const { toastIn, toastOut } = MOTION_ROLES
export const SENT_PILL_HEIGHT = 36
// What fits the pill's height; the sheet it opens grows with the text.
const PILL_MAX_FONT_SCALE = 1.5
const TRAY = 'tray'
const trayKey = () => TRAY

type StateKind = SentWorkspace['state']['kind']

export type TrayActions = {
  onOpen: (href: string) => void
  /** Opens the launcher on the computer, where a failed create's text is back. */
  onEdit: (hostId: string) => void
  onDismiss?: (id: number) => void
}

/** The sheet with each of them, and what the pill that opens it does. */
export function useSentWorkspaceSheet(
  staying: readonly SentWorkspace[],
  { onOpen, onEdit, onDismiss = dismissSentWorkspace }: TrayActions
) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [open, setOpen] = useState(false)
  // Emptied, it closes for good: the next workspace sent must not reopen it.
  if (open && staying.length === 0) {
    setOpen(false)
  }
  const followUp = useBottomDrawerFollowUp(() => setOpen(false))
  const act = (entry: SentWorkspace) => {
    onDismiss(entry.id)
    const href = readyHref(entry)
    if (href === null) {
      onEdit(entry.hostId)
    } else {
      onOpen(href)
    }
  }
  return {
    expanded: open,
    onExpand: () => setOpen(true),
    onOpen: act,
    onDismiss,
    sheet: (
      <KeyedBottomDrawer
        sheet={open && staying.length > 0 ? staying : null}
        sheetKey={trayKey}
        {...followUp.drawerProps}
      >
        {(shown) => (
          <>
            <View style={styles.header}>
              <SheetHeader title={sheetTitle(t, shown)} />
            </View>
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {/* Last sent first. */}
              {shown.toReversed().map((sent) => {
                const { kind } = sent.state
                const { title, detail } = rowWords(t, sent)
                const creating = kind === 'creating'
                // What went wrong is worth reading in full; where it is being made is not.
                const explains =
                  kind === 'failed' || (sent.state.kind === 'ready' && !!sent.state.warning)
                const action =
                  kind === 'ready' ? t('common.open', 'Open') : t('common.edit', 'Edit')
                return (
                  <View key={sent.id} style={styles.row}>
                    <View style={styles.rowMain}>
                      <ListRow
                        emphasis="content"
                        title={title}
                        leading={<StateMark kind={kind} />}
                        subtitle={creating ? undefined : detail}
                        subtitleLines={explains ? 3 : 1}
                        detail={
                          creating ? (
                            <ShimmerText style={type.rowSubtitle}>{detail}</ShimmerText>
                          ) : undefined
                        }
                        accessory={
                          creating ? undefined : <Text style={styles.action}>{action}</Text>
                        }
                        // Runs once the sheet is gone: iOS won't present the launcher over one still closing.
                        onPress={creating ? undefined : () => followUp.closeThen(() => act(sent))}
                        accessible={creating}
                        accessibilityLabel={`${title}. ${detail}${creating ? '' : `. ${action}`}`}
                      />
                    </View>
                    {creating ? null : (
                      <DismissButton onPress={() => onDismiss(sent.id)} style={styles.dismiss} />
                    )}
                  </View>
                )
              })}
            </ListGroup>
          </>
        )}
      </KeyedBottomDrawer>
    )
  }
}

function readyHref({ hostId, executionHost, state, thread }: SentWorkspace): string | null {
  return state.kind === 'ready'
    ? workspaceRouteHref(
        thread
          ? startedThreadSessionRoute(hostId, state)
          : hostNewWorktreeSessionRoute(
              hostId,
              state.worktreeId,
              state.name,
              createdWorkspaceWarning(state.warning)
            ),
        executionHost
      )
    : null
}

function sheetTitle(t: Translate, sent: readonly SentWorkspace[]): string {
  const chats = sent.filter(({ thread }) => thread).length
  return chats === 0
    ? t('newWorkspace.sent.title', 'New workspaces')
    : chats === sent.length
      ? t('newWorkspace.sent.titleChats', 'New chats')
      : t('newWorkspace.sent.titleMixed', 'New workspaces and chats')
}

const creatingWords = (t: Translate, { thread }: SentWorkspace) =>
  thread
    ? t('bots.groups.starting', 'Starting…')
    : t('hostScreen.hostPendingCreationRow.creatingWorkspace', 'Creating workspace…')

/** What was sent leads, so the row is known by it until the workspace has its name. */
function rowWords(t: Translate, sent: SentWorkspace): { title: string; detail: string } {
  const { state } = sent
  const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
  const place = joined(sent.project, sent.computer)
  const task = sent.task?.trim().split('\n')[0]
  if (state.kind === 'creating') {
    const creating = creatingWords(t, sent)
    return task
      ? { title: task, detail: joined(creating, place) }
      : { title: creating, detail: place }
  }
  if (state.kind === 'ready') {
    // Several chats can be in one workspace, so each keeps what was sent.
    const chat = sent.thread && task
    const where = chat ? state.name : undefined
    return {
      title: chat || state.name,
      detail: state.warning
        ? joined(where, state.warning)
        : joined(t('newWorkspace.sent.ready', 'Ready'), where, place)
    }
  }
  const failed = failedWords(t, sent, state.uncertain)
  const why =
    state.message &&
    (newerHostFeature(state.message, t) ?? describeCreateError(state.message, t).message)
  // Several can fail, so each says which it was.
  return task
    ? { title: task, detail: joined(failed, why || place) }
    : { title: failed, detail: joined(why, place) }
}

const failedWords = (t: Translate, { thread }: SentWorkspace, uncertain: boolean) =>
  thread
    ? uncertain
      ? t('newWorkspace.sent.unconfirmedStart', 'Couldn’t confirm it started')
      : t('bots.chatStartFailed', 'Couldn’t start the chat')
    : uncertain
      ? t('newWorkspace.sent.unconfirmed', 'Couldn’t confirm the workspace')
      : t('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace')

/** One line for them all: what needs you first, then what is still being made. */
function pillWords(
  t: Translate,
  sent: readonly SentWorkspace[]
): { kind: StateKind; label: string; spoken: string } {
  const [only] = sent
  if (sent.length === 1 && only) {
    const { state } = only
    const { title, detail } = rowWords(t, only)
    const label =
      state.kind === 'ready'
        ? state.name
        : state.kind === 'failed'
          ? failedWords(t, only, state.uncertain)
          : creatingWords(t, only)
    return { kind: state.kind, label, spoken: `${title}. ${detail}` }
  }
  // Several from here on, so only what needs attention can be one.
  const say = (kind: StateKind, label: string) => ({ kind, label, spoken: label })
  const count = (kind: StateKind) => sent.filter(({ state }) => state.kind === kind).length
  const failed = count('failed')
  const ready = count('ready')
  if (sent.some(({ thread }) => thread)) {
    return failed > 0
      ? say(
          'failed',
          failed === 1
            ? t('newWorkspace.sent.severalNeedAttention_one', '{{count}} needs attention', {
                count: failed
              })
            : t('newWorkspace.sent.severalNeedAttention_other', '{{count}} need attention', {
                count: failed
              })
        )
      : say(
          ready === sent.length ? 'ready' : 'creating',
          ready > 0
            ? t('newWorkspace.sent.readyOf', '{{ready}} of {{total}} ready', {
                ready,
                total: sent.length
              })
            : t('bots.groups.starting', 'Starting…')
        )
  }
  if (failed > 0) {
    return say(
      'failed',
      failed === 1
        ? t('newWorkspace.sent.needAttention_one', '{{count}} workspace needs attention', {
            count: failed
          })
        : t('newWorkspace.sent.needAttention_other', '{{count}} workspaces need attention', {
            count: failed
          })
    )
  }
  if (ready === sent.length) {
    return say(
      'ready',
      t('newWorkspace.sent.allReady_other', '{{count}} workspaces ready', { count: ready })
    )
  }
  return say(
    'creating',
    ready > 0
      ? t('newWorkspace.sent.someReady', '{{ready}} of {{total}} workspaces ready', {
          ready,
          total: sent.length
        })
      : t('newWorkspace.sent.creatingSeveral_other', 'Creating {{count}} workspaces…', {
          count: sent.length
        })
  )
}

let lastSpoken: string | null = null

/** One line for everything sent; it opens the sheet, or the one that is simply ready. */
export function SentWorkspacePill({
  sent,
  leaving,
  quiet = false,
  fromAbove = false,
  expanded,
  onExpand,
  onOpen,
  onDismiss
}: {
  sent: readonly SentWorkspace[]
  leaving: boolean
  /** Out of view: it holds still, and a screen reader doesn't hear it. */
  quiet?: boolean
  /** Drops in from the header instead of rising from the bar. */
  fromAbove?: boolean
  expanded: boolean
  onExpand: () => void
  onOpen: (entry: SentWorkspace) => void
  onDismiss: (id: number) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { elevation } = useUiTheme()
  const { kind, label, spoken } = pillWords(t, sent)
  // One that is simply ready opens from here; a warning is read in the sheet first.
  const [only] = sent
  const direct =
    sent.length === 1 && only?.state.kind === 'ready' && !only.state.warning ? only : null
  const openLabel = t('common.open', 'Open')
  // Mounts just off its place, then moves to it.
  const [arrived, setArrived] = useState(false)
  useEffect(() => setArrived(true), [])
  const motion = useMotionState(
    {
      opacity: arrived && !leaving ? 1 : 0,
      translateY: arrived ? 0 : toastIn.fromTranslateY * (fromAbove ? -1 : 1)
    },
    { duration: leaving ? toastOut.opacityMs : toastIn.ms, curve: EASE_OUT }
  )
  useEffect(() => {
    if (leaving) {
      lastSpoken = null
      return
    }
    // Android and pages hear the live region. Another screen's pill may have said it already.
    if (Platform.OS === 'ios' && !quiet && lastSpoken !== spoken) {
      lastSpoken = spoken
      AccessibilityInfo.announceForAccessibility(spoken)
    }
  }, [leaving, quiet, spoken])
  return (
    <MotionView
      ref={motion.ref}
      pointerEvents={leaving ? 'none' : 'auto'}
      accessibilityLiveRegion={quiet ? 'none' : 'polite'}
      style={[styles.pill, elevation.menu, motion.style]}
    >
      <Pressable
        onPress={() => (direct ? onOpen(direct) : onExpand())}
        accessibilityRole="button"
        accessibilityLabel={direct ? `${spoken}. ${openLabel}` : spoken}
        aria-expanded={direct ? undefined : expanded}
        aria-busy={kind === 'creating'}
        style={({ pressed }) => [
          styles.pillMain,
          kind === 'creating' && styles.pillMainWordsOnly,
          direct && styles.pillMainBesideDismiss,
          pressed && styles.pressed
        ]}
      >
        {kind === 'creating' ? (
          <ShimmerText
            style={styles.pillLabel}
            active={!quiet}
            maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}
          >
            {label}
          </ShimmerText>
        ) : (
          <>
            <StateMark kind={kind} />
            <Text
              style={[styles.pillLabel, direct && styles.pillLabelBesideAction]}
              maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}
              numberOfLines={1}
            >
              {label}
            </Text>
          </>
        )}
        {direct ? (
          <Text style={styles.pillAction} maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}>
            {openLabel}
          </Text>
        ) : (
          <ChevronUp size={16} color={colors.textMuted} strokeWidth={2.2} style={styles.still} />
        )}
      </Pressable>
      {direct ? (
        <DismissButton onPress={() => onDismiss(direct.id)} style={styles.pillDismiss} />
      ) : null}
    </MotionView>
  )
}

function StateMark({ kind }: { kind: StateKind }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.indicator}>
      <ControlSwap swapKey={kind} icon>
        {kind === 'failed' ? (
          <TriangleAlert size={18} color={colors.statusRed} strokeWidth={2} />
        ) : (
          // Still while it is being made, since the words beside it move; the check takes its place.
          <View style={kind === 'ready' ? styles.markReady : styles.markPending}>
            {kind === 'ready' ? (
              <Check size={12} color={colors.sheetGroup} strokeWidth={3} />
            ) : null}
          </View>
        )}
      </ControlSwap>
    </View>
  )
}

function DismissButton({ onPress, style }: { onPress: () => void; style: ViewStyle }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
      style={({ pressed }) => [style, pressed && { opacity: feedback.pressedOpacity }]}
    >
      <X size={16} color={colors.textMuted} strokeWidth={2.2} />
    </Pressable>
  )
}

const INDICATOR = 20
const TOUCH_HEIGHT = 44
const MARK = {
  width: 18,
  height: 18,
  borderRadius: radii.pill,
  alignItems: 'center',
  justifyContent: 'center'
} as const
const ACTION_PADDING = (32 - type.buttonCompact.lineHeight) / 2

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  pill: {
    height: SENT_PILL_HEIGHT,
    maxWidth: 320,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    ...glassSurface('control', scheme, { backgroundColor: colors.sheetGroup }),
    borderRadius: radii.pill
  },
  // A finger's height without a taller pill: the page ignores hitSlop, so it is real height.
  pillMain: {
    flexShrink: 1,
    height: TOUCH_HEIGHT,
    marginVertical: (SENT_PILL_HEIGHT - TOUCH_HEIGHT) / 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.sm,
    paddingRight: spacing.md
  },
  pillMainWordsOnly: { paddingLeft: spacing.lg },
  pillMainBesideDismiss: { paddingRight: spacing.xs },
  pillLabel: { ...type.buttonCompact, flexShrink: 1, fontWeight: '500', color: colors.textPrimary },
  // Quieter than Open, which is what the pill now offers.
  pillLabelBesideAction: { color: colors.textSecondary },
  pillAction: { ...type.buttonCompact, flexShrink: 0, color: colors.textPrimary },
  still: { flexShrink: 0 },
  pillDismiss: {
    width: 40,
    flexShrink: 0,
    height: TOUCH_HEIGHT,
    marginVertical: (SENT_PILL_HEIGHT - TOUCH_HEIGHT) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  indicator: {
    flexShrink: 0,
    width: INDICATOR,
    height: INDICATOR,
    alignItems: 'center',
    justifyContent: 'center'
  },
  markReady: { ...MARK, backgroundColor: colors.statusGreen },
  markPending: { ...MARK, borderWidth: 1.5, borderColor: colors.textMuted, opacity: 0.6 },
  header: { marginBottom: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center' },
  rowMain: { flex: 1 },
  action: {
    ...type.buttonCompact,
    color: colors.textPrimary,
    paddingVertical: ACTION_PADDING,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    overflow: 'hidden',
    backgroundColor: colors.translucentFill
  },
  dismiss: {
    width: 44,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -spacing.lg
  },
  pressed: { opacity: feedback.pressedOpacity }
}))
