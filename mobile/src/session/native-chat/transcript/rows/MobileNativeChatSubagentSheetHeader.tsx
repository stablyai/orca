import { Pressable, Text, View } from 'react-native'
import { ChevronLeft, X } from 'lucide-react-native'
import { AgentStateDot, AGENT_STATE_DOT_SIZE } from '../../../../agents/presentation/AgentStateDot'
import { nativeChatSubagentDotState } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-dot-state'
import {
  normalizeSubagentState,
  subagentWorkStartedAt
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import { subagentRoleLabel } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { subagentStateLabel } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-group-header'
import { formatContextTokenCount } from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import type { NativeChatSubagentEntry } from '../../../../../../src/shared/native-chat/native-chat-types'
import { pressedStyle, radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { Elapsed } from '../messages/MobileNativeChatSubagentGroup'
import { mobileNativeChatSubagentGroupSay } from '../messages/native-chat-subagent-group-copy'

/** Tops a subagent's sheet: its parent, its status, name, role and Needs you, then its state, time and tokens. */
export function MobileNativeChatSubagentSheetHeader({
  title,
  entry,
  needsYou,
  stop,
  fontScale,
  parentId,
  parentLabel,
  onClose,
  onOpen
}: {
  title: string
  entry: NativeChatSubagentEntry | undefined
  /** This subagent's own prompt waits on the person. */
  needsYou: boolean
  /** The open subagent's Stop, while its row in the agents strip can stop. */
  stop: React.ReactNode
  fontScale: number
  parentId: string | null
  parentLabel: string | undefined
  onClose: () => void
  onOpen: (agentId: string | null) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const say = mobileNativeChatSubagentGroupSay(t)
  const parentName = parentLabel ?? t('chat.subagentGroup.unnamed', 'Subagent')
  const state = entry ? normalizeSubagentState(entry.state) : null
  const role = subagentRoleLabel(entry?.agentType)
  const counting = state === 'working'
  const meta = scaledType(typography.metaSize, fontScale, 4)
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
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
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
        <View style={{ height: meta.lineHeight, paddingLeft: AGENT_STATE_DOT_SIZE + spacing.xs }}>
          <Text style={[styles.meta, meta]} numberOfLines={1}>
            {state ? capitalized(subagentStateLabel(state, 0, 1, say)) : null}
            {entry?.startedAt !== undefined ? (
              <>
                {' · '}
                <Elapsed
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
  title: {
    ...type.navTitle,
    flexShrink: 1,
    minWidth: 0,
    color: colors.textPrimary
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
    backgroundColor: colors.agentQuestion,
    color: colors.onAgentQuestion
  }
}))
