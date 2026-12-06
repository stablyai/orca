import { MobileForkMarkedName } from '../session/fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../session/fork/mobile-fork-marked-name'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import { isAntigravityReferenceSession } from '../../../src/shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { StatusBadge } from '../ui/components/Badge'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type {
  MobileAgentHistoryCard,
  MobileAgentHistoryResumeActionState
} from './agent-history-session-card'

type Props = {
  card: MobileAgentHistoryCard
  session: AiVaultSession | null
  showCurrentWorktreeBadge: boolean
  resumeActionState?: MobileAgentHistoryResumeActionState
  onResume?: (session: AiVaultSession) => void | Promise<void>
  /** What a tap does: resume, or hand the session off while History picks one. */
  primaryAction?: 'resume' | 'handoff'
  onLongPress?: (session: AiVaultSession) => void
}

// One session as Paper's two-line list row: the agent's mark, its title, the last thing said, and
// when; a tap resumes or picks it. Drawn here because a fork's title carries a muted mark.
export function AgentHistorySessionRow({
  card,
  session,
  showCurrentWorktreeBadge,
  resumeActionState,
  onResume,
  primaryAction = 'resume',
  onLongPress
}: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const count = card.messageCount
  const messages =
    count === null
      ? null
      : count === 1
        ? t('agentHistory.sessionHistoryList.messages_one', '{{count}} message', { count })
        : t('agentHistory.sessionHistoryList.messages_other', '{{count}} messages', { count })
  const detail =
    card.lastMessage || (messages ? `${card.agentLabel} · ${messages}` : card.agentLabel)
  const here = showCurrentWorktreeBadge && card.isCurrentWorktree
  const busy = resumeActionState?.loading === true
  const disabled = resumeActionState?.disabled === true || !session || !onResume
  const action =
    primaryAction === 'handoff'
      ? t('agentHistory.handoff.title', 'Hand off to agent')
      : session && isAntigravityReferenceSession(session)
        ? t('agentHistory.sessionHistoryList.continueInCli', 'Continue in CLI')
        : t('agentHistory.sessionHistoryList.resumeSession', 'Resume agent session')

  return (
    <Pressable
      onPress={() => {
        if (session && onResume && !disabled) {
          void onResume(session)
        }
      }}
      onLongPress={
        session && onLongPress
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
      accessibilityLabel={card.forked ? mobileForkAccessibleName(card.title, t) : card.title}
      accessibilityHint={action}
    >
      {({ pressed }) => (
        <MotionSurface
          className="flex-row items-center gap-3 px-4 py-3"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <View className="w-10 items-center">
            <MobileAgentIcon agentId={card.agent} size={24} />
          </View>
          <View className="min-w-0 flex-1">
            <Text variant="headline" numberOfLines={1}>
              {card.forked ? <MobileForkMarkedName name={card.title} /> : card.title}
            </Text>
            <Text variant="subhead" tone="muted" numberOfLines={1}>
              {detail}
            </Text>
          </View>
          {busy || card.timeAgo || here ? (
            <View className="shrink-0 items-end gap-0.5 self-start pt-0.5">
              {busy ? (
                <Spinner />
              ) : card.timeAgo ? (
                <Text variant="footnote" tone="muted" numberOfLines={1} className="tabular-nums">
                  {card.timeAgo}
                </Text>
              ) : null}
              {here ? (
                <StatusBadge
                  label={t('agentHistory.sessionHistoryList.thisWorkspace', 'This workspace')}
                />
              ) : null}
            </View>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
