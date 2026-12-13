import type { ChatAccountAction } from '@/components/status-bar/accounts/ProviderAccountChatButton'
import { createContext, useContext, type ReactNode } from 'react'

import { extractUncShareHost } from '../../../../../shared/file-access/unc-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import type { NativeChatFileLinkContext } from '../links/actions/native-chat-file-link-context'

export function isLocalCodexAccountTarget(
  target: ChatAccountAction['target'],
  directory: Pick<NativeChatFileLinkContext, 'worktreePath' | 'runtimeEnvironmentId'> | null,
  wslDistro: string | null | undefined
): boolean {
  return (
    target.kind === 'local' &&
    !wslDistro &&
    directory?.runtimeEnvironmentId === null &&
    !!directory.worktreePath &&
    !isWslUncPath(directory.worktreePath) &&
    !extractUncShareHost(directory.worktreePath)
  )
}

export type UsageLimitActions = {
  account: ReactNode
  codex?: ChatAccountAction & { key: string }
  handOff?: () => void
  /** True when this chat's provider supports automatic account switching and has 2+ saved switchable accounts. */
  canAutoSwitch?: boolean
  disabled: boolean
  /** Hand off is gathering the chat's context. */
  preparing: boolean
}

/** Exported for fixtures and tests; `NativeChatUsageLimitActionsProvider` is the only production writer. */
export const UsageLimitActionsContext = createContext<UsageLimitActions | null>(null)

/** The account switcher and Hand off a usage-limit row offers; null outside a structured chat. */
export function useNativeChatUsageLimitActions(): UsageLimitActions | null {
  return useContext(UsageLimitActionsContext)
}
