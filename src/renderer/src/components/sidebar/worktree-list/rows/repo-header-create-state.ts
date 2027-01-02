import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import type { Repo } from '#shared/repository/repo-types'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import { getSelectedRepoSshGate } from '../../../../lib/workspace/creation/new-workspace-ssh-gate'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

type RepoHeaderCreateState = {
  disabled: boolean
  tooltip: string
  ariaLabel: string
  requiresSshReconnect: boolean
}

export function getRepoHeaderCreateState(
  input: {
    repo: Repo
    label: string
    /** From selectRepoSshGateInput, so a paired server's own target reads that server's state. */
    sshGate: { connectionId: string | null; status: SshConnectionStatus | null }
    startsChat?: boolean
  },
  t: Translate = translate
): RepoHeaderCreateState {
  const chatLabel = input.startsChat
    ? t('threads.newChatIn', 'New chat in {{project}}', { project: input.label })
    : null
  if (!isGitRepoKind(input.repo)) {
    return {
      disabled: false,
      tooltip:
        chatLabel ??
        t(
          'auto.components.sidebar.repo.header.create.state.62e71f2d5d',
          'Create workspace for {{value0}}',
          { value0: input.label }
        ),
      ariaLabel:
        chatLabel ??
        t(
          'auto.components.sidebar.repo.header.create.state.62e71f2d5d',
          'Create workspace for {{value0}}',
          { value0: input.label }
        ),
      requiresSshReconnect: false
    }
  }

  const sshGate = getSelectedRepoSshGate(input.sshGate)
  if (sshGate.selectedRepoRequiresConnection) {
    return {
      disabled: true,
      tooltip: t(
        'auto.components.sidebar.repo.header.create.state.6d022563a8',
        'Reconnect SSH target before creating workspaces'
      ),
      ariaLabel: t(
        'auto.components.sidebar.repo.header.create.state.3a70acd808',
        'Reconnect SSH target before creating workspaces for {{value0}}',
        { value0: input.label }
      ),
      requiresSshReconnect: true
    }
  }

  return {
    disabled: false,
    tooltip:
      chatLabel ??
      t(
        'auto.components.sidebar.repo.header.create.state.992cfbc44b',
        'Create new worktree for {{value0}}',
        { value0: input.label }
      ),
    ariaLabel:
      chatLabel ??
      t(
        'auto.components.sidebar.repo.header.create.state.992cfbc44b',
        'Create new worktree for {{value0}}',
        { value0: input.label }
      ),
    requiresSshReconnect: false
  }
}
