import { toast } from 'sonner'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { resolveCliChatResumeSource, type CliChatResumeSource } from './cli-chat-resume-source'

/** The menu captured its source when it opened; resolve it again when the action runs. */
export function resolveLiveCliChatResumeSource(
  requested: Pick<CliChatResumeSource, 'tabId' | 'workspaceId' | 'paneKey'>
): CliChatResumeSource | null {
  const source = resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), {
    tab: { id: requested.tabId, worktreeId: requested.workspaceId },
    paneKey: requested.paneKey
  })
  if (!source || source.hostUpdateRequired) {
    return null
  }
  if (!source.busy) {
    return source
  }
  toast.info(
    translate(
      'components.native-chat.resumeInNewChat.agentBusy',
      'Wait for the current turn to finish, then switch surfaces.'
    )
  )
  return null
}
