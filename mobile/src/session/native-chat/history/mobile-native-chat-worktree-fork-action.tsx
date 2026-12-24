import { AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY } from '../../../../../src/shared/ai-vault/resume/ai-vault-resume-preparation'
import { AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { Bot } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { MobileForkIcon } from '../../../components/icons/MobileForkIcon'
import { getMobilePalette } from '../../../theme/mobile-theme'
import type { MobileSessionController } from '../../use-mobile-session-controller'
import { requestMobileWorktreeFork } from './mobile-native-chat-worktree-fork-requests'
import {
  mobileSubagentForkAvailable,
  type MobileWorktreeForkMode
} from '../../mobile-structured-chat-worktree-fork'

type Translate = (key: string, fallback: string) => string

/** "Fork into New Worktree" for the open chat; null where it is not a chat or the host can't. */
export function mobileWorktreeForkAction(
  controller: Pick<
    MobileSessionController,
    'hostCapabilities' | 'isFloatingWorkspaceRoute' | 'connState' | 'hostId' | 'worktreeId'
  >,
  tab: { id: string; type: string } | null | undefined,
  t: Translate,
  onDismiss?: () => void,
  mode: MobileWorktreeForkMode = 'worktree'
): ActionSheetAction | null {
  const terminal = tab?.type === 'terminal'
  if (
    !tab ||
    (tab.type !== 'agent-session' && !terminal) ||
    (terminal &&
      (mode === 'subagent' ||
        !controller.hostCapabilities?.includes(AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY))) ||
    controller.isFloatingWorkspaceRoute ||
    !controller.hostCapabilities?.includes(AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY) ||
    (mode === 'subagent' && !mobileSubagentForkAvailable(controller.hostCapabilities))
  ) {
    return null
  }
  const subagent = mode === 'subagent'
  return {
    id: subagent ? 'forkAsSubagent' : 'forkIntoWorktree',
    label: subagent
      ? t('chat.fork.subagent.menu', 'Fork as Background Subagent')
      : t('chat.fork.worktree.menu', 'Fork into New Worktree'),
    hint: subagent
      ? t('chat.fork.subagent.menuHint', 'A copy of this chat works on a task and reports back')
      : t('chat.fork.worktree.menuHint', 'A new worktree with a copy of this chat'),
    ...(subagent
      ? { icon: Bot }
      : {
          renderIcon: () => <MobileForkIcon size={16} color={getMobilePalette().textSecondary} />
        }),
    disabled: controller.connState !== 'connected',
    closeBeforePress: true,
    onPress: () => {
      onDismiss?.()
      requestMobileWorktreeFork(
        { hostId: controller.hostId, worktreeId: controller.worktreeId, tabId: tab.id },
        mode
      )
    }
  }
}
