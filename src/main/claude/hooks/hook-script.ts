import { buildHookProcessCapture } from '../../agent-hooks/installation/scripts/hook-process-capture'
import {
  buildPosixClaudeVSCodeHookGuardLines,
  buildWindowsClaudeVSCodeHookGuardLines
} from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { buildWindowsAgentHookCurlPostCommand } from '../../agent-hooks/installation/commands/windows-agent-hook-post-command'
import {
  buildPosixAgentHookPostCommand,
  buildPosixHookMetadataCacheLines
} from '../../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixScrubSafeEnvRestoreLines,
  buildWindowsScrubSafeEnvRestoreLines
} from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  buildPosixCursorReplayGuardLines,
  buildWindowsCursorReplayGuardLines
} from '../../agent-hooks/installation/scripts/cursor-replay-guard'
import {
  buildPosixGrokReplayGuardLines,
  buildWindowsGrokReplayGuardLines
} from '../../agent-hooks/installation/scripts/grok-replay-guard'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookCoordinateGuardLines,
  POSIX_HOOK_STDIN_EXEC
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  buildPosixClaudeDecisionModeLines,
  buildPosixClaudeDecisionPreludeLines,
  buildWindowsClaudePermissionAnswerLines,
  WINDOWS_CLAUDE_PERMISSION_ANSWER_BRANCH,
  wrapPosixClaudeDecisionPost
} from './claude-hook-decision-script'
import {
  WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
  buildPosixClaudeBackgroundJobGuardLines
} from '../../agent-hooks/installation/scripts/claude-background-job-guard'

export function getManagedScript(
  target: 'local' | 'posix' = 'local',
  options: {
    source?: AgentHookSource
    skipExternalClaudeHooks?: boolean
    // Only Claude Code itself reads PreToolUse and PermissionRequest decisions; compatible CLIs keep print-then-post.
    decidesPreToolUse?: boolean
    /** Spool tool events only for the WSL guest relay hand-over path. */
    spoolToolEvents?: boolean
  } = {}
): string {
  const source = options.source ?? 'claude'
  const skipExternal = options.skipExternalClaudeHooks === true
  const decides = options.decidesPreToolUse === true
  if (target === 'local' && process.platform === 'win32') {
    const guardLines = [
      ...(skipExternal ? buildWindowsClaudeVSCodeHookGuardLines() : []),
      // CLAUDE_CODE_SUBPROCESS_ENV_SCRUB drops ORCA_PANE_KEY; restore it before any guard reads it.
      ...buildWindowsScrubSafeEnvRestoreLines(),
      // Exit before endpoint load or stdin reads outside Orca (#11549).
      buildWindowsCmdPaneEarlyExitLine(),
      // Refresh endpoint coordinates for PTYs surviving an Orca restart.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookCoordinateGuardLines(),
      WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
      ...(skipExternal
        ? [
            ...buildWindowsGrokReplayGuardLines(),
            ...buildWindowsCursorReplayGuardLines(),
            // Devin imports Claude hooks; skip duplicate posts to preserve Devin attribution.
            'if not "%DEVIN_PROJECT_DIR%"=="" exit /b 0'
          ]
        : [])
    ]
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      ...(decides ? [WINDOWS_CLAUDE_PERMISSION_ANSWER_BRANCH] : []),
      // Permission hooks fail closed on empty stdout, including skip paths.
      'echo {}',
      ...guardLines,
      // Avoid a PowerShell startup per hook.
      buildWindowsAgentHookCurlPostCommand(source),
      'exit /b 0',
      ...(decides ? buildWindowsClaudePermissionAnswerLines(guardLines) : []),
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Permission hooks fail closed on empty stdout, including skip paths.
    ...(decides ? buildPosixClaudeDecisionPreludeLines() : ['printf "{}\\n"']),
    // CLAUDE_CODE_SUBPROCESS_ENV_SCRUB drops ORCA_PANE_KEY; restore it before any guard or spool reads it.
    ...buildPosixScrubSafeEnvRestoreLines(),
    ...buildPosixHookPayloadCapture('exit', POSIX_HOOK_STDIN_EXEC),
    // A VS Code extension session can inherit the launching Orca pane's hook credentials.
    ...(skipExternal ? buildPosixClaudeVSCodeHookGuardLines() : []),
    ...(decides ? buildPosixClaudeDecisionModeLines() : []),
    ...(skipExternal
      ? [...buildPosixGrokReplayGuardLines(), ...buildPosixCursorReplayGuardLines()]
      : []),
    ...buildPosixHookSpoolLines(source, undefined, {
      spoolToolEvents: options.spoolToolEvents === true
    }),
    ...(skipExternal
      ? [
          // Devin imports Claude hooks; skip duplicate posts to preserve Devin attribution.
          'if [ -n "$DEVIN_PROJECT_DIR" ]; then',
          '  exit 0',
          'fi'
        ]
      : []),
    ...buildPosixClaudeBackgroundJobGuardLines(),
    ...buildPosixHookMetadataCacheLines(),
    ...(source === 'claude' ? buildHookProcessCapture({ reuseOnToolEvents: decides }) : []),
    // Surviving PTYs need fresh endpoint coordinates; suppress errors and survive outer set -e.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  unset ORCA_AGENT_HOOK_TRANSPORT',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Keep hook JSON off argv and avoid URL-encoded paths that trigger IDS rules.
    ...(decides
      ? wrapPosixClaudeDecisionPost(
          buildPosixAgentHookPostCommand(source, {
            decisionHeaderVar: 'orca_hook_decides',
            cachedMetadata: true
          })
        )
      : buildPosixAgentHookPostCommand(source, { cachedMetadata: true }).map((line, index, lines) =>
          index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
        )),
    'exit 0',
    ''
  ].join('\n')
}
