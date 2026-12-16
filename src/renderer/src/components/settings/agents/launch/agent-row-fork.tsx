import type React from 'react'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { tuiAgentNeedsCommandSetting } from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { isNativeChatAgent } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { pinAssistant } from '@/components/assistants/assistant-actions'
import { useTranslate } from '@/i18n/use-translate'
import { DropdownMenuItem } from '../../../ui/dropdown-menu'
import { CustomAcpAgentIdentityInputs } from './CustomAcpAgentIconInput'

/** This build's additions to an agent's settings row. */
export type RowFork = {
  /** "Pin to sidebar…" in the row's menu; absent where the agent can't run as a chat. */
  pinItem?: React.ReactNode
  /** Shown first in a detected agent's details, e.g. the Custom ACP agent's name. */
  nameControl?: React.ReactNode
}

/** An agent with no stock program is found only through its own Command, PATH and arguments. */
export function showsFullSetupFor(agentId: TuiAgent, isDetected: boolean): boolean {
  return isDetected || tuiAgentNeedsCommandSetting(agentId)
}

function PinAssistantItem({ agentId }: { agentId: TuiAgent }): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuItem onSelect={() => void pinAssistant(agentId)}>
      {t('assistants.pin', 'Pin to sidebar…')}
    </DropdownMenuItem>
  )
}

/** `canPin`: the agent's CLI is detected here, or its chat runs without one. */
export function agentRowFork(
  agentId: TuiAgent,
  settings: GlobalSettings | undefined,
  canPin: boolean
): RowFork {
  return {
    pinItem:
      settings && canPin && isNativeChatAgent(agentId) ? (
        <PinAssistantItem agentId={agentId} />
      ) : undefined,
    nameControl:
      settings && agentId === 'custom-acp' ? (
        <CustomAcpAgentIdentityInputs settings={settings} />
      ) : undefined
  }
}
