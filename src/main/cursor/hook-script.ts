import { dirname, join, win32 } from 'node:path'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import {
  buildWindowsHookPowerShellCommand,
  isSafeUnicodeWindowsBatchHookPath
} from '../agent-hooks/installation/commands/windows-hook-command'
import { wrapWindowsDirectCmdHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { wrapWindowsPowerShellEncodedCommand } from '../agent-hooks/installation/commands/windows-powershell-hook-launcher'
import {
  createManagedCommandMatcher,
  removeManagedCommands,
  type ManagedCommandPredicate
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import { posixCurlCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  buildPosixGrokReplayGuardLines,
  buildWindowsGrokReplayGuardLines
} from '../agent-hooks/installation/scripts/grok-replay-guard'
import { quoteStartupArg } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getCursorHookResponse, type CursorEvent } from './hook-events'

const CURSOR_HOOK_RESPONSE_ENV = 'ORCA_CURSOR_HOOK_RESPONSE'
// Only beforeSubmitPrompt replies differently from {}; one wrapper avoids per-event PowerShell startup.
export const CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME = 'cursor-before-submit-prompt-hook.cmd'

export function getWindowsPromptWrapperScriptPath(coreScriptPath: string): string {
  // Preserve Windows separators when called with win32 paths on a POSIX test host.
  return coreScriptPath.includes('\\')
    ? win32.join(win32.dirname(coreScriptPath), CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME)
    : join(dirname(coreScriptPath), CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME)
}

export function getWindowsPromptWrapperScript(): string {
  const response = getCursorHookResponse('beforeSubmitPrompt')
  return [
    '@echo off',
    // Preserve literal ! characters in the percent-expanded core path.
    'setlocal DisableDelayedExpansion',
    `set "${CURSOR_HOOK_RESPONSE_ENV}=${response}"`,
    'set "ORCA_CURSOR_HOOK_CORE=%~dp0cursor-hook.cmd"',
    'if not exist "%ORCA_CURSOR_HOOK_CORE%" goto :missing_core',
    // Transfer control without CALL's second expansion of percent signs in the path.
    '"%ORCA_CURSOR_HOOK_CORE%"',
    ':missing_core',
    `echo ${response}`,
    'exit /b 0',
    ''
  ].join('\r\n')
}

const cursorCommandMatchers = [
  createManagedCommandMatcher('cursor-hook.sh'),
  createManagedCommandMatcher(CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME)
]

export const isCursorManagedCommand: ManagedCommandPredicate = (command) =>
  cursorCommandMatchers.some((matcher) => matcher(command))

export function hasStaleManagedCursorCommand(
  hooks: Record<string, HookDefinition[] | undefined>,
  expectedByEvent: ReadonlyMap<string, string>
): boolean {
  return Object.entries(hooks).some(([eventName, definitions]) => {
    if (!Array.isArray(definitions)) {
      return false
    }
    const expected = expectedByEvent.get(eventName)
    return definitions.some((definition) => {
      if (!isPlainObject(definition)) {
        return false
      }
      const commands = [
        definition.command,
        definition.bash,
        definition.powershell,
        ...(Array.isArray(definition.hooks)
          ? definition.hooks.map((hook) => (isPlainObject(hook) ? hook.command : undefined))
          : [])
      ]
      return commands.some((cmd) => isCursorManagedCommand(cmd) && cmd !== expected)
    })
  })
}

export function stripManagedCursorHookEntries(
  hooks: Record<string, HookDefinition[] | undefined>,
  skipEvents?: ReadonlySet<string>
): boolean {
  let changed = false
  for (const [eventName, definitions] of Object.entries(hooks)) {
    if (skipEvents?.has(eventName) || !Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isCursorManagedCommand)
    if (cleaned.length !== definitions.length || cleaned.some((d, i) => d !== definitions[i])) {
      changed = true
    }
    if (cleaned.length === 0) {
      delete hooks[eventName]
    } else {
      hooks[eventName] = cleaned
    }
  }
  return changed
}

export function getPosixManagedCommand(scriptPath: string, eventName: CursorEvent): string {
  const response = getCursorHookResponse(eventName)
  return wrapPosixHookCommand(
    scriptPath,
    { [CURSOR_HOOK_RESPONSE_ENV]: response },
    { fallbackStdout: response }
  )
}

export function getWindowsManagedCommand(scriptPath: string, eventName: CursorEvent): string {
  const response = getCursorHookResponse(eventName)
  const entryPath = response === '{}' ? scriptPath : getWindowsPromptWrapperScriptPath(scriptPath)
  const direct = wrapWindowsDirectCmdHookCommand(entryPath)
  if (direct) {
    return direct
  }
  const command = buildWindowsHookPowerShellCommand(
    scriptPath,
    { [CURSOR_HOOK_RESPONSE_ENV]: response },
    { fallbackStdout: response }
  )
  // PowerShell 5.1 defaults to the ANSI code page when translating hook stdin.
  return wrapWindowsPowerShellEncodedCommand(
    `[Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; ${command}`,
    { useProcessPolicyEnvironment: isSafeUnicodeWindowsBatchHookPath(scriptPath) }
  )
}

export function getManagedCommand(scriptPath: string, eventName: CursorEvent): string {
  if (process.platform !== 'win32') {
    // Cursor uses the login shell; wrap the POSIX guard in sh with portable quoting.
    return `/bin/sh -c ${quoteStartupArg(getPosixManagedCommand(scriptPath, eventName), 'posix')}`
  }
  return getWindowsManagedCommand(scriptPath, eventName)
}

export function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      // Delayed expansion corrupts literal ! characters in paths and hook coordinates.
      'setlocal DisableDelayedExpansion',
      // Cursor permission hooks reject empty or invalid stdout (#15462).
      `if defined ${CURSOR_HOOK_RESPONSE_ENV} (echo %${CURSOR_HOOK_RESPONSE_ENV}%) else (echo {})`,
      // Refresh endpoints for PTYs that survived an Orca restart.
      'if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%ORCA_AGENT_HOOK_ENDPOINT%" 2>nul',
      ...buildWindowsHookEnvironmentGuardLines(),
      ...buildWindowsGrokReplayGuardLines(),
      buildWindowsAgentHookPostCommand('cursor'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Cursor permission hooks reject empty or invalid stdout (#15462).
    `if [ -n "$${CURSOR_HOOK_RESPONSE_ENV}" ]; then`,
    `  printf '%s\\n' "$${CURSOR_HOOK_RESPONSE_ENV}"`,
    'else',
    '  printf "{}\\n"',
    'fi',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixGrokReplayGuardLines(),
    ...buildPosixHookSpoolLines('cursor'),
    // Refresh endpoints for PTYs that survived an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Form encoding handles path-bearing IDs; stdin keeps large payloads off the command line.
    `printf '%s' "$payload" | ${posixCurlCommand()} -sS -X POST "http://127.0.0.1:\${ORCA_AGENT_HOOK_PORT}/hook/cursor" \\`,
    '  --connect-timeout 0.5 --max-time 1.5 \\',
    '  -H "Content-Type: application/x-www-form-urlencoded" \\',
    '  -H "X-Orca-Agent-Hook-Token: ${ORCA_AGENT_HOOK_TOKEN}" \\',
    '  --data-urlencode "paneKey=${ORCA_PANE_KEY}" \\',
    '  --data-urlencode "tabId=${ORCA_TAB_ID}" \\',
    '  --data-urlencode "launchToken=${ORCA_AGENT_LAUNCH_TOKEN}" \\',
    '  --data-urlencode "worktreeId=${ORCA_WORKTREE_ID}" \\',
    '  --data-urlencode "env=${ORCA_AGENT_HOOK_ENV}" \\',
    '  --data-urlencode "version=${ORCA_AGENT_HOOK_VERSION}" \\',
    '  --data-urlencode "payload@-" >/dev/null 2>&1 || spool_hook_event',
    'exit 0',
    ''
  ].join('\n')
}
