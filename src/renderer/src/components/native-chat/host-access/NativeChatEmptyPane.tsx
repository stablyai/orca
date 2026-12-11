import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { useBotChatPersona } from '../../bots/bot-chat-persona'
import { NativeChatEmptyState } from './NativeChatEmptyState'
import { NativeChatInstallHero } from './NativeChatInstallHero'
import type { NativeChatInstallSlotState } from './NativeChatInstallSlot'
import type { BotChatHome } from '../../bots/bot-workspace'
import type { RefObject } from 'react'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { NativeChatTranscriptAttachments } from '../transcript-attachments/NativeChatTranscriptAttachments'

export function NativeChatEmptyPane(props: {
  slot: NativeChatInstallSlotState
  agent: AgentType
  home: BotChatHome | null
  /** Where an earlier chat's transcript attaches; absent where none are offered. */
  composerRef?: RefObject<NativeChatComposerHandle | null>
}): React.JSX.Element {
  const { slot, agent, home, composerRef } = props
  const persona = useBotChatPersona(home)
  return slot.kind === 'install' ? (
    <NativeChatInstallHero slot={slot} agentLabel={structuredAgentLabel(agent)} />
  ) : (
    <NativeChatEmptyState
      kind="empty"
      agent={agent}
      persona={persona}
      // A bot's chat opens on its own purpose, not the workspace's history.
      footer={
        persona || !home || !composerRef ? null : (
          <NativeChatTranscriptAttachments worktreeId={home.worktreeId} composerRef={composerRef} />
        )
      }
    />
  )
}
