import { memo, useMemo } from 'react'
import { MessageSquare } from 'lucide-react-native'
import { ActivityIndicator, Pressable, Text, View, type TextStyle } from 'react-native'
import type { Translate } from '../i18n/mobile-i18n'
import { MobileForkMarkedName } from '../session/fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../session/fork/mobile-fork-marked-name'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import { isAntigravityReferenceSession } from '../../../src/shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { useTimeAgo } from '../hooks/use-time-ago'
import { buildMobileAgentHistoryCard } from './agent-history-session-card'
import { stylesSheet } from './agent-history-styles'
import { useThemedStyles } from '../theme/themed-styles'

type Props = {
  session: AiVaultSession
  activeWorktreePath: string | null
  announceCurrentWorktree: boolean
  resumingSessionId: string | null
  onResume?: (session: AiVaultSession) => void | Promise<void>
  /** What a tap does: resume, or hand the session off while History picks one. */
  primaryAction?: 'resume' | 'handoff'
  onLongPress?: (session: AiVaultSession) => void
}

function SessionRow({
  activeWorktreePath,
  session,
  announceCurrentWorktree,
  resumingSessionId,
  onResume,
  primaryAction = 'resume',
  onLongPress
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const card = useMemo(
    () => buildMobileAgentHistoryCard(session, activeWorktreePath, t),
    [session, activeWorktreePath, t]
  )
  const count = card.messageCount
  const messages =
    count === null
      ? null
      : count === 1
        ? t('agentHistory.sessionHistoryList.messages_one', '{{count}} message', { count })
        : t('agentHistory.sessionHistoryList.messages_other', '{{count}} messages', { count })
  const source =
    session.subagentSource === 'orca'
      ? t('agentHistory.sessionHistoryList.orcaWorker', 'Orca worker')
      : session.subagentSource === 'codex'
        ? t('agentHistory.sessionHistoryList.subagent', 'Sub-agent')
        : null
  const title = card.forked ? mobileForkAccessibleName(card.title, t) : card.title
  const here =
    announceCurrentWorktree && card.isCurrentWorktree
      ? t('agentHistory.sessionHistoryList.thisWorkspace', 'This workspace')
      : null
  const busy = resumingSessionId === session.id
  const disabled = resumingSessionId !== null || !onResume
  const action =
    primaryAction === 'handoff'
      ? t('agentHistory.handoff.title', 'Hand off to agent')
      : isAntigravityReferenceSession(session)
        ? t('agentHistory.sessionHistoryList.continueInCli', 'Continue in CLI')
        : t('agentHistory.sessionHistoryList.resumeSession', 'Resume agent session')

  return (
    <Pressable
      onPress={() => {
        if (onResume && !disabled) {
          void onResume(session)
        }
      }}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress(session)
            }
          : undefined
      }
      delayLongPress={onLongPress ? 400 : undefined}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      accessibilityLabel={[title, card.agentLabel, source, here, messages]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint={action}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <View style={styles.leading}>
        <MobileAgentIcon agentId={card.agent} size={18} />
      </View>
      <View style={styles.main}>
        <View style={styles.line}>
          <Text style={styles.title} numberOfLines={1}>
            {card.forked ? <MobileForkMarkedName name={card.title} /> : card.title}
          </Text>
          {busy ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : card.updatedAtMs !== null ? (
            <SessionAge at={card.updatedAtMs} style={styles.timeAgo} t={t} />
          ) : null}
        </View>
        <View style={styles.line}>
          {!card.lastMessage && count !== null ? (
            <MessageSquare size={13} color={colors.textSecondary} />
          ) : null}
          <Text style={styles.detail} numberOfLines={1}>
            {card.lastMessage || count}
          </Text>
          {source ? (
            <Text style={styles.source} numberOfLines={1}>
              {source}
            </Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  )
}

export const AgentHistorySessionRow = memo(SessionRow)

function SessionAge({ at, style, t }: { at: number; style: TextStyle; t: Translate }) {
  const text = useTimeAgo(at, t)
  return <Text style={style}>{text}</Text>
}
