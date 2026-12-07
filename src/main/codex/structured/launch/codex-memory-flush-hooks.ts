import { posix, win32 } from 'node:path'
import { buildCodexHookCommand } from '../../hooks/definitions/codex-hook-command-form'
import {
  computeCodexTrustedHash,
  computeCodexTrustKey
} from '../../trust/identity/codex-trust-identity'

export function codexMemoryFlushHookConfig(launcher?: string): Record<string, unknown> {
  if (process.platform === 'win32' && !launcher) {
    throw new Error('Memory preservation requires the host CLI launcher')
  }
  const command =
    process.platform === 'win32'
      ? `${buildCodexHookCommand(launcher!)} bot knowledge pre-compact`
      : '"${ORCA_CLI_COMMAND}" bot knowledge pre-compact'
  const sourcePath =
    process.platform === 'win32'
      ? win32.join('C:\\', '<session-flags>', 'config.toml')
      : posix.join('/', '<session-flags>', 'config.toml')
  const hook = { type: 'command', command, timeout: 125, async: false }
  const entries = [{ event: 'PreCompact', eventLabel: 'pre_compact' as const, matcher: '^auto$' }]
  const states: Record<string, unknown> = {}
  const config: Record<string, unknown> = {}
  for (const entry of entries) {
    const identity = {
      sourcePath,
      eventLabel: entry.eventLabel,
      groupIndex: 0,
      handlerIndex: 0,
      command,
      timeoutSec: 125,
      ...(entry.matcher ? { matcher: entry.matcher } : {})
    }
    config[`hooks.${entry.event}`] = [
      { ...(entry.matcher ? { matcher: entry.matcher } : {}), hooks: [hook] }
    ]
    states[computeCodexTrustKey(identity)] = {
      enabled: true,
      trusted_hash: computeCodexTrustedHash(identity)
    }
  }
  config['hooks.state'] = states
  return config
}
