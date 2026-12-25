import { useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronDown, ChevronLeft, X } from 'lucide-react-native'
import { AgentStateDot, AGENT_STATE_DOT_SIZE } from '../../../../agents/presentation/AgentStateDot'
import { PullDownMenu } from '../../../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { nativeChatSubagentDotState } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-dot-state'
import {
  normalizeSubagentState,
  subagentWorkStartedAt
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import { subagentRoleLabel } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { subagentStateLabel } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-group-header'
import type { NativeChatSubagentSwitcherItem } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-switcher-items'
import { formatContextTokenCount } from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { pressedStyle, radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatElapsed } from '../messages/MobileNativeChatElapsed'
import { mobileNativeChatSubagentGroupSay } from '../messages/native-chat-subagent-group-copy'

// Desktop's menu indents a child by 0.875rem a level; the phone's menu keeps to its spacing scale.
const SWITCHER_INDENT = spacing.md

/** Tops a subagent's sheet: its parent, its name, which opens the subagent menu, its status, role and Needs you, then its state, time and tokens. */
export function MobileNativeChatSubagentSheetHeader({
  title,
  agentId,
  entry,
  entries,
  switcher,
  needsYou,
  stop,
  fontScale,
  parentId,
  parentLabel,
  onClose,
  onOpen
}: {
  title: string
  /** The open subagent's id, checked in the menu. */
  agentId: string | undefined
  entry: NativeChatSubagentEntry | undefined
  /** Every subagent the sheet can open, in roster order, each child right under its spawner. */
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  switcher: readonly NativeChatSubagentSwitcherItem[]
  /** This subagent's own prompt waits on the person. */
  needsYou: boolean
  /** The open subagent's Stop, while its row in the agents strip can stop. */
  stop: React.ReactNode
  fontScale: number
  parentId: string | null
  parentLabel: string | undefined
  onClose: () => void
  /** Null is the main agent, which closes the drawer. */
  onOpen: (agentId: string | null) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const say = mobileNativeChatSubagentGroupSay(t)
  const menuAnchor = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const parentName = parentLabel ?? t('chat.subagentGroup.unnamed', 'Subagent')
  const state = entry ? normalizeSubagentState(entry.state) : null
  const role = subagentRoleLabel(entry?.agentType)
  const counting = state === 'working'
  const meta = scaledType(typography.metaSize, fontScale, 4)
  const stateWord = (value: NativeChatSubagentState): string =>
    capitalized(subagentStateLabel(value, 0, 1, say))
  const menuGroups: (readonly ActionSheetAction[])[] = [
    [
      {
        label: t('chat.subagentGroup.mainAgent', 'Main agent'),
        onPress: () => onOpen(null)
      }
    ],
    switcher.map((item): ActionSheetAction => {
      const listed = entries.get(item.id)
      const listedState = listed ? normalizeSubagentState(listed.state) : null
      return {
        id: item.id,
        label: item.label,
        // As desktop's switcher, a label wraps to two lines rather than ellipsizing.
        labelLines: 2,
        status: listedState ? stateWord(listedState) : undefined,
        checked: item.id === agentId,
        renderLeading: () => (
          <View style={[styles.switcherDot, { marginLeft: item.depth * SWITCHER_INDENT }]}>
            {listedState ? (
              <AgentStateDot state={nativeChatSubagentDotState(listedState)} decorative />
            ) : null}
          </View>
        ),
        onPress: () => onOpen(item.id)
      }
    })
  ]
  return (
    <View style={styles.header}>
      <View style={styles.main}>
        <View style={styles.nameLine}>
          {parentId ? (
            <Pressable
              testID="subagent-parent"
              accessibilityRole="button"
              accessibilityLabel={t('chat.subagentGroup.backToParent', 'Back to {{name}}', {
                name: parentName
              })}
              onPress={() => onOpen(parentId)}
              style={({ pressed }) => [styles.parentLink, pressed && pressedStyle]}
            >
              <ChevronLeft size={16} color={colors.textSecondary} strokeWidth={2.2} />
              <Text style={styles.parentText} numberOfLines={1}>
                {parentName}
              </Text>
            </Pressable>
          ) : null}
          {state ? <AgentStateDot state={nativeChatSubagentDotState(state)} decorative /> : null}
          <Pressable
            ref={menuAnchor}
            testID="subagent-menu"
            accessibilityRole="button"
            accessibilityLabel={t('chat.subagentGroup.openMenu', 'Open subagent menu: {{name}}', {
              name: title
            })}
            onPress={() => setMenuOpen(true)}
            style={({ pressed }) => [styles.nameButton, pressed && pressedStyle]}
          >
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            <ChevronDown size={16} color={colors.textMuted} strokeWidth={2.2} />
          </Pressable>
          {role ? (
            <Text
              style={[styles.pill, styles.rolePill, scaledType(typography.metaSize, fontScale, 4)]}
              numberOfLines={1}
            >
              {role}
            </Text>
          ) : null}
          {needsYou ? (
            <Text
              style={[styles.pill, styles.needsYou, scaledType(typography.metaSize, fontScale, 4)]}
              numberOfLines={1}
            >
              {t('chat.subagentGroup.needsYou', 'Needs you')}
            </Text>
          ) : null}
        </View>
        {/* Keeps its height without an entry, so the header never jumps between subagents. */}
        <View
          style={{
            height: meta.lineHeight,
            paddingLeft: AGENT_STATE_DOT_SIZE + spacing.xs,
            flexDirection: 'row'
          }}
        >
          {/* Its own polite region, so finishing is announced but the ticking elapsed time is not. */}
          <Text style={[styles.meta, meta]} numberOfLines={1} accessibilityLiveRegion="polite">
            {state ? stateWord(state) : null}
          </Text>
          <Text style={[styles.meta, meta, { flexShrink: 1 }]} numberOfLines={1}>
            {entry?.startedAt !== undefined ? (
              <>
                {' · '}
                <MobileNativeChatElapsed
                  startedAt={subagentWorkStartedAt(entry) ?? entry.startedAt}
                  settledAt={entry.settledAt ?? null}
                  counting={counting}
                />
              </>
            ) : null}
            {typeof entry?.tokens === 'number'
              ? ` · ${say('tokens', { value0: formatContextTokenCount(entry.tokens) })}`
              : null}
          </Text>
        </View>
      </View>
      <View style={styles.actions}>
        {stop}
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close', 'Close')}
          hitSlop={8}
          style={({ pressed }) => [styles.closeButton, pressed && pressedStyle]}
        >
          <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      </View>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={menuAnchor}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
    </View>
  )
}

/** Desktop's sentence case for a state word: "Working", "Status unavailable". */
function capitalized(word: string): string {
  return word.charAt(0).toLocaleUpperCase() + word.slice(1)
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
    paddingBottom: spacing.xsm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  main: {
    flex: 1,
    minWidth: 0
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  nameButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    minHeight: 44,
    flexShrink: 1,
    minWidth: 0
  },
  title: {
    ...type.navTitle,
    flexShrink: 1,
    minWidth: 0,
    color: colors.textPrimary
  },
  switcherDot: {
    width: AGENT_STATE_DOT_SIZE,
    height: AGENT_STATE_DOT_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  meta: {
    color: colors.textMuted
  },
  parentLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    minHeight: 44,
    flexShrink: 1,
    minWidth: 0
  },
  parentText: {
    ...type.footnote,
    flexShrink: 1,
    minWidth: 0,
    color: colors.textSecondary
  },
  pill: {
    flexShrink: 1,
    minWidth: 0,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xs,
    overflow: 'hidden'
  },
  rolePill: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    color: colors.textMuted
  },
  needsYou: {
    backgroundColor: colors.agentQuestionTint,
    color: colors.agentQuestionText
  }
}))
