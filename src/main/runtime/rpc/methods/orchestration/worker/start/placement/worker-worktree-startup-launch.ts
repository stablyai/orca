import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

type CreateArgs = Parameters<OrcaRuntimeService['createManagedWorktree']>[0]

export function workerStartupLaunch(args: {
  startupPrompt?: string
  onStartupPromptCarry?: (carried: boolean) => void
  launchPreferences?: CreateArgs['startupLaunchPreferences']
  claudeAccountId?: string
}): Partial<CreateArgs> {
  return {
    ...(args.startupPrompt ? { startupPrompt: args.startupPrompt } : {}),
    ...(args.onStartupPromptCarry ? { onStartupPromptCarry: args.onStartupPromptCarry } : {}),
    ...(args.launchPreferences ? { startupLaunchPreferences: args.launchPreferences } : {}),
    ...(args.claudeAccountId ? { startupClaudeAccount: args.claudeAccountId } : {})
  }
}
