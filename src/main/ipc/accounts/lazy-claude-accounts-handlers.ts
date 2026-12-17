import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { MoveUnheldClaudeSessions } from './claude-accounts'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

const CLAUDE_ACCOUNT_IPC_CHANNELS = [
  'claudeAccounts:list',
  'claudeAccounts:add',
  'claudeAccounts:cancelPendingLogin',
  'claudeAccounts:reauthenticate',
  'claudeAccounts:waitForSignInLink',
  'claudeAccounts:remove',
  'claudeAccounts:rename',
  'claudeAccounts:select',
  'claudeAccounts:moveUnheldRunningSessions'
] as const

export function registerLazyClaudeAccountHandlers(
  loadClaudeAccounts: () => Promise<ClaudeAccountService>,
  moveUnheldSessions: MoveUnheldClaudeSessions
): void {
  registerLazyIpcHandleGroup(CLAUDE_ACCOUNT_IPC_CHANNELS, async (ipc) => {
    const [{ registerClaudeAccountIpcHandlers }, claudeAccounts] = await Promise.all([
      import('./claude-accounts'),
      loadClaudeAccounts()
    ])
    registerClaudeAccountIpcHandlers(claudeAccounts, moveUnheldSessions, ipc)
  })
}
