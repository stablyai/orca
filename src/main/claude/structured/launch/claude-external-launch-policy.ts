import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import {
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  type ClaudeCliFlagSupport,
  type ClaudeCliLaunch
} from '../../cli-capabilities/claude-cli-flag-support'

export async function requireExternalClaudeLaunch(
  support: Pick<ClaudeCliFlagSupport, 'check'> | undefined,
  launch: ClaudeCliLaunch
): Promise<void> {
  if ((launch.prefixArgs?.length ?? 0) > 0) {
    throw new Error('External A2A requires a Claude executable without configured prefix arguments')
  }
  // Older CLIs silently ignore client_composed and expand untrusted @path/commands.
  if (
    (await support?.check(
      { option: 'client_composed', firstVersion: '2.1.248' },
      launch,
      CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS
    )) !== 'supported'
  ) {
    throw new Error(
      'External A2A requires verified Claude Code 2.1.248 or later for literal client input'
    )
  }
}

export function externalClaudeEnvironment(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return overlayEnvironmentVariables(
    env,
    {
      CLAUDE_CODE_ARTIFACT: '0',
      CLAUDE_CODE_ENABLE_CFC: '0',
      CLAUDE_CODE_PLUGIN_DIRS: '',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false'
    },
    platform
  )
}
