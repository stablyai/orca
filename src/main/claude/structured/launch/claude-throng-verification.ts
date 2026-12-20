import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-types'

/**
 * Only the host can opt a trusted worktree into running repository checks.
 * Never take these paths from the session environment or a project setting.
 * Use the 0.6.0 hook directly so no plugin MCP server or global hooks are installed.
 */
export async function claudeThrongVerification(
  cwd: string,
  env: NodeJS.ProcessEnv,
  readOnly: boolean,
  args: { extraArgs?: Record<string, string | null>; prefixArgs?: readonly string[] }
): Promise<Pick<ClaudeStructuredSdkOptions, 'settings'>> {
  const root = env.ORCA_THRONG_WORKTREE
  if (!root || readOnly || !isAbsolute(root) || !(await sameWorktree(root, cwd))) {
    return {}
  }
  const command = env.ORCA_THRONG_NODE
  const hook = env.ORCA_THRONG_HOOK
  if (!command || !hook || !isAbsolute(command) || !isAbsolute(hook)) {
    throw new Error(
      'Set ORCA_THRONG_NODE and ORCA_THRONG_HOOK to absolute paths or unset ORCA_THRONG_WORKTREE.'
    )
  }
  // Both Command and Arguments can supply --settings. Never displace the user's policy.
  if (
    Object.hasOwn(args.extraArgs ?? {}, 'settings') ||
    args.prefixArgs?.some((arg) => arg === '--settings' || arg.startsWith('--settings='))
  ) {
    throw new Error('Remove the Claude --settings argument or unset ORCA_THRONG_WORKTREE.')
  }
  const run = (phase: 'turn-start' | 'stop', timeout: number) => ({
    type: 'command' as const,
    command,
    args: [hook, phase],
    timeout
  })
  return {
    settings: {
      hooks: {
        UserPromptSubmit: [{ hooks: [run('turn-start', 30)] }],
        Stop: [
          { hooks: [{ ...run('stop', 600), statusMessage: 'Throng is verifying the change' }] }
        ]
      }
    }
  }
}

// On a case-sensitive volume, differently cased paths may be separate repositories.
// Only ask the filesystem when two otherwise identical paths differ in case.
async function sameWorktree(root: string, cwd: string): Promise<boolean> {
  const selected = resolve(root)
  const current = resolve(cwd)
  if (selected === current) {
    return true
  }
  if (selected.toLowerCase() !== current.toLowerCase()) {
    return false
  }
  try {
    const [a, b] = await Promise.all([
      stat(selected, { bigint: true }),
      stat(current, { bigint: true })
    ])
    return a.isDirectory() && b.isDirectory() && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino
  } catch {
    return false
  }
}
