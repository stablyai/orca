import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { buildWindowsAgentHookPostCommand } from '../commands/windows-agent-hook-post-command'
import { buildPosixAgentHookPostCommand, buildPosixFormHookPostCommand } from './hook-post-command'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine
} from './hook-stdin-contract'

export type HookScriptTarget = 'local' | 'posix'

/** Reload live coordinates for PTYs that outlive an Orca restart; a file race or parse error must not reach the agent. */
export const POSIX_HOOK_ENDPOINT_RELOAD_LINES: readonly string[] = [
  'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
  '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
  'fi'
]

const POSIX_HOOK_POST_FIELDS = [
  'paneKey=${ORCA_PANE_KEY}',
  'tabId=${ORCA_TAB_ID}',
  'worktreeId=${ORCA_WORKTREE_ID}',
  'env=${ORCA_AGENT_HOOK_ENV}',
  'version=${ORCA_AGENT_HOOK_VERSION}'
]
const SPOOL_FAILED_POST = ' >/dev/null 2>&1 || spool_hook_event'

/** Form fields preserve arbitrary path text; payload and tokens stay off curl's command line. */
export function buildSpooledFormPost(
  source: AgentHookSource,
  extraFields: readonly string[] = []
): string[] {
  return buildPosixFormHookPostCommand({
    pathname: `/hook/${source}`,
    includeLaunchToken: true,
    dataUrlencodeFields: [...POSIX_HOOK_POST_FIELDS, ...extraFields],
    suffix: SPOOL_FAILED_POST
  })
}

export function buildSpooledJsonPost(source: AgentHookSource): string[] {
  const lines = buildPosixAgentHookPostCommand(source)
  return [...lines.slice(0, -1), `${lines.at(-1)}${SPOOL_FAILED_POST}`]
}

type PosixHookSteps = {
  post: readonly string[]
  /** Runs before anything reads stdin or the environment. */
  beforeStdin?: readonly string[]
  capture?: readonly string[]
  afterStdin?: readonly string[]
  beforeReload?: readonly string[]
  afterReload?: readonly string[]
  beforePost?: readonly string[]
}

type WindowsHookSteps = {
  beforePaneCheck?: readonly string[]
  beforePost?: readonly string[]
}

/** The script most agents run on each hook event, with an agent's own steps at the named points. */
export function buildStatusHookScript(
  source: AgentHookSource,
  target: HookScriptTarget,
  posix: PosixHookSteps,
  windows: WindowsHookSteps
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      // Delayed expansion corrupts literal ! characters in paths and hook coordinates.
      'setlocal DisableDelayedExpansion',
      ...(windows.beforePaneCheck ?? []),
      buildWindowsCmdPaneEarlyExitLine(),
      ...(windows.beforePost ?? []),
      buildWindowsAgentHookPostCommand(source),
      'exit /b 0',
      ''
    ].join('\r\n')
  }
  return buildPosixStatusHookScript(source, posix)
}

export function buildPosixStatusHookScript(source: AgentHookSource, steps: PosixHookSteps): string {
  return [
    '#!/bin/sh',
    ...(steps.beforeStdin ?? []),
    ...(steps.capture ?? buildPosixHookPayloadCapture()),
    ...(steps.afterStdin ?? []),
    ...buildPosixHookSpoolLines(source),
    ...(steps.beforeReload ?? []),
    ...POSIX_HOOK_ENDPOINT_RELOAD_LINES,
    ...(steps.afterReload ?? []),
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    ...(steps.beforePost ?? []),
    ...steps.post,
    'exit 0',
    ''
  ].join('\n')
}
