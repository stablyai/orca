import {
  buildPosixStatusHookScript,
  buildSpooledFormPost,
  type HookScriptTarget
} from '../agent-hooks/installation/scripts/status-hook-script'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import {
  buildPosixHookPayloadCapture,
  POSIX_HOOK_JSON_STDIN
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  buildWindowsGrokHookScript,
  GROK_HOME_ENVELOPE_MAX_LENGTH
} from './windows-grok-hook-script'

export function getGrokManagedScriptFileName(): string {
  return process.platform === 'win32' ? 'grok-hook.cmd' : 'grok-hook.sh'
}

export function getGrokManagedScriptPath(): string {
  return getSharedManagedScriptPath(getGrokManagedScriptFileName())
}

export function getGrokManagedCommand(scriptPath: string): string {
  return process.platform === 'win32'
    ? wrapWindowsBatchHookCommand(scriptPath)
    : wrapPosixHookCommand(scriptPath)
}

export function getGrokManagedScript(target: HookScriptTarget = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return buildWindowsGrokHookScript()
  }

  return buildPosixStatusHookScript('grok', {
    capture: buildPosixHookPayloadCapture('exit', POSIX_HOOK_JSON_STDIN),
    beforePost: [
      'grok_home=',
      `if [ -n "\${GROK_HOME:-}" ] && [ "\${#GROK_HOME}" -le ${GROK_HOME_ENVELOPE_MAX_LENGTH} ]; then`,
      '  grok_home=$GROK_HOME',
      'fi'
    ],
    post: buildSpooledFormPost('grok', ['grokHome=${grok_home}'])
  })
}
