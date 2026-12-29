import { useEffect, useState, type ReactNode } from 'react'
import { AccessibilityInfo, ActivityIndicator, Platform, Pressable, Text, View } from 'react-native'
import { useGlobalSearchParams } from 'expo-router'
import { Check, TriangleAlert, X } from 'lucide-react-native'
import { MotionView } from '../../components/motion/css-transition'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import {
  createdWorkspaceWarning,
  hostNewWorktreeSessionRoute
} from '../../host-new-worktree-session-route'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { firstParam } from '../../navigation/route-param-reader'
import { workspaceRouteHref } from '../../navigation/workspace-execution-host'
import { MobileNativeChatControlSwap } from '../../session/native-chat/input/mobile-native-chat-control-swap'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useUiTheme } from '../../ui/theme/ui-theme'
import {
  dismissOpenedWorkspace,
  dismissSentWorkspace,
  useSentWorkspaces,
  type SentWorkspace
} from './sent-workspaces'

const MAX_CARDS = 3
const { toastIn, toastOut } = MOTION_ROLES

type CardActions = {
  onOpen: (href: string) => void
  /** Opens the launcher on the computer, where a failed create's text is back. */
  onEdit: (hostId: string) => void
}

/** What became of the workspaces sent from this phone, floating over Home and every computer's list. */
export function SentWorkspaceCards({
  bottomInset,
  children,
  ...actions
}: CardActions & {
  bottomInset: number
  /** Toasts that share the spot, drawn above the cards. */
  children?: (bottomInset: number) => ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const [height, setHeight] = useState(0)
  const shown = useSentWorkspaces().slice(-MAX_CARDS)
  return (
    <>
      {shown.length > 0 ? (
        <View
          pointerEvents="box-none"
          style={[styles.stack, { bottom: bottomInset + spacing.sm }]}
          onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        >
          <DismissOnceOpened />
          {shown.map((entry) => (
            <SentWorkspaceCard key={entry.id} sent={entry} {...actions} />
          ))}
        </View>
      ) : null}
      {children?.(shown.length > 0 ? bottomInset + spacing.sm + height : bottomInset)}
    </>
  )
}

/** A workspace reached another way needs no card. */
function DismissOnceOpened() {
  const params = useGlobalSearchParams<{
    hostId?: string
    worktreeId?: string
    executionHost?: string
  }>()
  const hostId = firstParam(params.hostId)
  const worktreeId = firstParam(params.worktreeId)
  const executionHost = firstParam(params.executionHost)
  const sent = useSentWorkspaces()
  useEffect(() => {
    if (hostId && worktreeId) {
      dismissOpenedWorkspace(hostId, worktreeId, executionHost)
    }
  }, [hostId, worktreeId, executionHost, sent])
  return null
}

/** What was sent leads, so the card is known by it until the workspace has its name. */
function useCardWords(sent: SentWorkspace): { title: string; detail: string } {
  const t = useMobileTranslation()
  const { state } = sent
  const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
  const place = joined(sent.project, sent.computer)
  if (state.kind === 'creating') {
    const creating = t('hostScreen.hostPendingCreationRow.creatingWorkspace', 'Creating workspace…')
    const task = sent.task?.trim().split('\n')[0]
    return task
      ? { title: task, detail: joined(creating, place) }
      : { title: creating, detail: place }
  }
  if (state.kind === 'ready') {
    return {
      title: state.name,
      detail: state.warning || joined(t('newWorkspace.sent.ready', 'Ready'), place)
    }
  }
  const title = state.uncertain
    ? t('newWorkspace.sent.unconfirmed', 'Couldn’t confirm the workspace')
    : t('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace')
  return { title, detail: state.message === title ? place : state.message }
}

function SentWorkspaceCard({ sent, onOpen, onEdit }: CardActions & { sent: SentWorkspace }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { elevation } = useUiTheme()
  const { state, leaving } = sent
  const { title, detail } = useCardWords(sent)
  // Mounts below its place, then rises to it.
  const [arrived, setArrived] = useState(false)
  useEffect(() => setArrived(true), [])
  const motion = useMotionState(
    {
      opacity: arrived && !leaving ? 1 : 0,
      translateY: arrived ? 0 : toastIn.fromTranslateY
    },
    { duration: leaving ? toastOut.opacityMs : toastIn.ms, curve: EASE_OUT }
  )
  useEffect(() => {
    // Android and pages hear the live region.
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(`${title}. ${detail}`)
    }
  }, [title, detail])
  const act = () => {
    dismissSentWorkspace(sent.id)
    if (state.kind === 'ready') {
      onOpen(
        workspaceRouteHref(
          hostNewWorktreeSessionRoute(
            sent.hostId,
            state.worktreeId,
            state.name,
            createdWorkspaceWarning(state.warning)
          ),
          sent.executionHost
        )
      )
    } else {
      onEdit(sent.hostId)
    }
  }
  const creating = state.kind === 'creating'
  const action = state.kind === 'ready' ? t('common.open', 'Open') : t('common.edit', 'Edit')
  return (
    <MotionView
      ref={motion.ref}
      pointerEvents={leaving ? 'none' : 'auto'}
      accessibilityLiveRegion="polite"
      style={[styles.card, elevation.menu, motion.style]}
    >
      <Pressable
        onPress={act}
        disabled={creating}
        accessibilityRole={creating ? 'progressbar' : 'button'}
        accessibilityLabel={[title, detail, creating ? '' : action].filter(Boolean).join('. ')}
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}
      >
        <View style={styles.indicator}>
          <MobileNativeChatControlSwap swapKey={state.kind} icon>
            {creating ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : state.kind === 'ready' ? (
              <View style={[styles.mark, { backgroundColor: colors.statusGreen }]}>
                <Check size={13} color={colors.sheetGroup} strokeWidth={3} />
              </View>
            ) : (
              <TriangleAlert size={19} color={colors.statusRed} strokeWidth={2} />
            )}
          </MobileNativeChatControlSwap>
        </View>
        <View style={styles.words}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {detail ? (
            <Text style={styles.detail} numberOfLines={creating ? 1 : 3}>
              {detail}
            </Text>
          ) : null}
        </View>
        {creating ? null : (
          <View style={styles.action}>
            <Text style={styles.actionText}>{action}</Text>
          </View>
        )}
      </Pressable>
      {creating ? null : (
        <Pressable
          onPress={() => dismissSentWorkspace(sent.id)}
          accessibilityRole="button"
          accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
          style={({ pressed }) => [styles.dismiss, pressed && styles.pressed]}
        >
          <X size={16} color={colors.textMuted} strokeWidth={2.2} />
        </Pressable>
      )}
    </MotionView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  stack: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    gap: spacing.sm
  },
  card: {
    width: '100%',
    maxWidth: 480,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 60,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg
  },
  indicator: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  mark: {
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  words: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...type.rowTitle, fontWeight: '600', color: colors.textPrimary },
  detail: { ...type.rowSubtitle, color: colors.textSecondary },
  action: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  actionText: { ...type.buttonCompact, color: colors.textPrimary },
  dismiss: {
    width: 44,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -spacing.lg
  },
  pressed: { opacity: feedback.pressedOpacity }
}))
