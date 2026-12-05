import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useState } from 'react'
import { useAppStore } from '@/store/index'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { AiVaultSessionSurfaceSwitchMenuItems } from '../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import { forkPaneSessionInCli } from '@/components/terminal-pane/session-fork/terminal-pane-cli-session-fork'
import { resolveCliChatResumeSource } from './cli-chat-resume-source'
import { runCliChatResume, useCliChatResumePending } from './cli-chat-resume-run'
import { resolveTabCliForkPaneKey } from './tab-cli-session-fork-source'

/** A CLI tab's surface moves. Each is gated on its own: a host that cannot resume into chat still
 *  forks the conversation into a new terminal. */
export function CliChatResumeMenuItems({
  tab,
  leadingSeparator,
  onComplete
}: {
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>
  leadingSeparator: boolean
  onComplete?: () => void
}): React.JSX.Element | null {
  const [state] = useState(() => {
    const store = useAppStore.getState()
    return {
      source: resolveCliChatResumeSource(store, readRuntimeStatuses(), { tab }),
      forkPaneKey: resolveTabCliForkPaneKey(store, tab)
    }
  })
  const pending = useCliChatResumePending(state.source)
  // Radix disables pointer events on disabled items, so a tooltip-less "update" item would only confuse.
  const chatSource = state.source?.hostUpdateRequired ? null : state.source
  const forkPaneKey = state.forkPaneKey
  if (!chatSource && !forkPaneKey) {
    return null
  }
  return (
    <>
      {leadingSeparator ? <ContextMenuSeparator /> : null}
      {chatSource ? (
        <AiVaultSessionSurfaceSwitchMenuItems
          action="switch"
          menuKind="context"
          tooltipSide="right"
          chatPending={pending}
          onResumeInNewChat={(event) => {
            event.preventDefault()
            void runCliChatResume(chatSource).finally(() => onComplete?.())
          }}
        />
      ) : null}
      {forkPaneKey ? (
        <AiVaultSessionSurfaceSwitchMenuItems
          action="resume"
          menuKind="context"
          tooltipSide="right"
          showCliTooltip={false}
          onResumeInNewCli={(_event, placement) => {
            void forkPaneSessionInCli({
              paneKey: forkPaneKey,
              tabId: tab.id,
              worktreeId: tab.worktreeId,
              placement
            })
          }}
        />
      ) : null}
    </>
  )
}
