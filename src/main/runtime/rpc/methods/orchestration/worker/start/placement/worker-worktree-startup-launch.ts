import type { RuntimeManagedWorktreeCreateArgs } from '../../../../../../workspaces/creation/runtime-managed-worktree-create-types'

export function workerStartupLaunch(args: {
  startupPrompt?: string
  onStartupPromptCarry?: (carried: boolean) => void
  launchPreferences?: RuntimeManagedWorktreeCreateArgs['startupLaunchPreferences']
  claudeAccountId?: string
}): Partial<RuntimeManagedWorktreeCreateArgs> {
  return {
    ...(args.startupPrompt ? { startupPrompt: args.startupPrompt } : {}),
    ...(args.onStartupPromptCarry ? { onStartupPromptCarry: args.onStartupPromptCarry } : {}),
    ...(args.launchPreferences ? { startupLaunchPreferences: args.launchPreferences } : {}),
    ...(args.claudeAccountId ? { startupClaudeAccount: args.claudeAccountId } : {})
  }
}
