import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useContext, useState } from 'react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { CliChatResumeMenuItem } from './CliChatResumeMenuItem'
import { resolveCliChatResumeSource } from './cli-chat-resume-source'
import { runCliChatResume, useCliChatResumePending } from './cli-chat-resume-run'

export function CliChatResumeMenuItems({
  tab,
  leadingSeparator,
  onComplete
}: {
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>
  leadingSeparator: boolean
  onComplete?: () => void
}): React.JSX.Element | null {
  const confirm = useContext(ConfirmationDialogContext)
  const [source] = useState(() =>
    resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), { tab })
  )
  const pending = useCliChatResumePending(source)
  // Radix disables pointer events on disabled items, so a tooltip-less "update" item would only confuse.
  if (!source || source.hostUpdateRequired) {
    return null
  }
  return (
    <>
      {leadingSeparator ? <ContextMenuSeparator /> : null}
      <CliChatResumeMenuItem
        Item={ContextMenuItem}
        pending={pending}
        onSelect={(event) => {
          event.preventDefault()
          void runCliChatResume(source, confirm).finally(() => onComplete?.())
        }}
      />
    </>
  )
}
