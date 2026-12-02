import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useState } from 'react'
import { useAppStore } from '@/store/index'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { AiVaultSessionSurfaceSwitchMenuItems } from '../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import { resolveCliChatResumeSource } from './cli-chat-resume-source'
import { runCliChatResume, useCliChatResumePending } from './cli-chat-resume-run'
import { cliChatResumeSourceIsBusy } from '../../../../../shared/agent-session/view/agent-handoff-activity'

export function CliChatResumeMenuItems({
  tab,
  leadingSeparator,
  onComplete
}: {
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>
  leadingSeparator: boolean
  onComplete?: () => void
}): React.JSX.Element | null {
  const [source] = useState(() =>
    resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), { tab })
  )
  const pending = useCliChatResumePending(source)
  const busy = useAppStore((state) =>
    source ? cliChatResumeSourceIsBusy(state.agentStatusByPaneKey, source.paneKey) : false
  )
  // Radix disables pointer events on disabled items, so a tooltip-less "update" item would only confuse.
  if (!source || source.hostUpdateRequired) {
    return null
  }
  return (
    <>
      {leadingSeparator ? <ContextMenuSeparator /> : null}
      <AiVaultSessionSurfaceSwitchMenuItems
        action="switch"
        menuKind="context"
        tooltipSide="right"
        chatPending={pending || busy}
        onResumeInNewChat={(event) => {
          event.preventDefault()
          void runCliChatResume(source).finally(() => onComplete?.())
        }}
      />
    </>
  )
}
