import { useState } from 'react'
import { RotateCcw } from 'lucide-react-native'
import type { BotAgent } from '../../../src/shared/bot-types'
import type { BotProposal } from '../../../src/shared/bots/bot-proposal'
import { ListRow } from '../components/list/ListGroup'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { mobileNativeChatSessionOptionSay } from '../session/native-chat/input/session-options/native-chat-session-option-copy'
import { activeProposalLaunch, formatProposalLaunchValue } from './new-bot-proposal-launch'

export function useProposalLaunchValue(
  proposal: BotProposal | undefined,
  agent: BotAgent,
  seedAgent: BotAgent | undefined
): string | null {
  const t = useMobileTranslation()
  return formatProposalLaunchValue(
    activeProposalLaunch(proposal, agent, seedAgent),
    agent,
    mobileNativeChatSessionOptionSay(t)
  )
}

export function NewBotLaunchRow(props: { value: string; loading: boolean; onPick: () => void }) {
  const t = useMobileTranslation()
  return (
    <ListRow
      title={t('bots.settings.model', 'Model')}
      value={props.value}
      picker
      busy={props.loading}
      onPress={props.onPick}
    />
  )
}

export function NewBotLaunchSheet(props: {
  visible: boolean
  agent: BotAgent
  value: string | null
  onClear: () => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  // Keep the last shown label and agent so clearing or an async fallback animates out cleanly.
  const [shown, setShown] = useState<{ agent: BotAgent; value: string } | null>(
    props.value ? { agent: props.agent, value: props.value } : null
  )
  if (props.value && (shown?.value !== props.value || shown.agent !== props.agent)) {
    setShown({ agent: props.agent, value: props.value })
  }
  return (
    <ActionSheetModal
      visible={props.visible && shown !== null}
      title={t('bots.settings.model', 'Model')}
      onClose={props.onClose}
      actions={
        shown
          ? [
              {
                id: 'keep',
                label: shown.value,
                renderIcon: () => <MobileAgentIcon agentId={shown.agent} size={16} />,
                checked: true,
                onPress: () => {}
              },
              {
                id: 'default',
                label: t('bots.settings.useChatDefaults', 'Use chat defaults'),
                icon: RotateCcw,
                onPress: props.onClear
              }
            ]
          : []
      }
    />
  )
}
