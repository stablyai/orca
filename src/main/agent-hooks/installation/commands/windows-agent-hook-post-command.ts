import type { AgentHookSource } from '../../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { isWindowsHookHelperPostSupported } from '../../../claude/hooks/windows-hook-helper-state'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildWindowsHookCoordinateGuardLines
} from '../scripts/hook-stdin-contract'
import {
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME,
  WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE
} from './windows-native-hook-executable'

// 60% of the shortest registered hook timeout: Copilot 5 s -> 3000 ms, others (including Codex) 10 s -> 6000 ms.
const DEFAULT_WINDOWS_HOOK_LIMIT_MS = 6_000
const COPILOT_WINDOWS_HOOK_LIMIT_MS = 3_000

export type WindowsAgentHookExtraField = readonly [
  field: string,
  envVar: string,
  options?: { delayed?: boolean }
]

export type WindowsAgentHookPostOptions = {
  /** Extra `field=ENV_VAR` helper args and matching curl `--data-urlencode` lines (except `payload`). */
  extraFields?: readonly WindowsAgentHookExtraField[]
  /** Fallback-only lines inserted after the port/token guards and before curl. */
  fallbackBeforeCurl?: readonly string[]
  /** Fallback-only lines inserted after curl. */
  fallbackAfterCurl?: readonly string[]
  delayedExpansion?: boolean
  stdinFile?: string
}

/**
 * Only the handled exit code proves the helper owned stdin; an older copy (0) or missing binary
 * falls through to the fallback, and a crash (negative NTSTATUS) exits to avoid a duplicate post.
 */
export function buildWindowsNativeHookRunLines(
  args: string,
  options: { onHandled?: string; onCrash?: string } = {}
): string[] {
  const helper = `"%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}"`
  const onHandled = options.onHandled ?? 'exit /b 0'
  const onCrash = options.onCrash ?? 'exit /b 0'
  return [
    `if exist ${helper} (`,
    `  ${helper} ${args} >nul 2>nul`,
    `  if errorlevel ${WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE} if not errorlevel ${WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE + 1} ${onHandled}`,
    `  if not errorlevel 0 ${onCrash}`,
    ')'
  ]
}

export function buildWindowsAgentHookPostCommand(
  source: AgentHookSource,
  options: WindowsAgentHookPostOptions = {}
): string {
  const extraFields = options.extraFields ?? []
  const limitMs =
    source === 'copilot' ? COPILOT_WINDOWS_HOOK_LIMIT_MS : DEFAULT_WINDOWS_HOOK_LIMIT_MS
  const postArgs = [
    'post',
    source,
    String(limitMs),
    ...extraFields.map(([field, envVar]) => `${field}=${envVar}`)
  ].join(' ')
  const delimiter = options.delayedExpansion ? '!' : '%'
  const stdinPrefix =
    options.delayedExpansion && options.stdinFile ? `<"${options.stdinFile}" ` : ''
  const env = (name: string): string => `${delimiter}${name}${delimiter}`
  const curlExtraFormLines = extraFields
    .filter(([field]) => field !== 'payload')
    .map(([field, envVar, fieldOptions]) => {
      const fieldDelimiter = fieldOptions?.delayed ? '!' : '%'
      return `    --data-urlencode "${field}=${fieldDelimiter}${envVar}${fieldDelimiter}" ^`
    })
  const invoke = (authArg: string): string =>
    [
      `  ${stdinPrefix}"${env('SystemRoot')}\\System32\\curl.exe" -sS -X POST "http://127.0.0.1:${env('ORCA_AGENT_HOOK_PORT')}/hook/${source}" ^`,
      '    --connect-timeout 0.5 --max-time 1.5 ^',
      '    --noproxy "127.0.0.1" ^',
      '    -H "Content-Type: application/x-www-form-urlencoded" ^',
      `    ${authArg} ^`,
      `    --data-urlencode "paneKey=${env('ORCA_PANE_KEY')}" ^`,
      `    --data-urlencode "tabId=${env('ORCA_TAB_ID')}" ^`,
      `    --data-urlencode "launchToken=${env('ORCA_AGENT_LAUNCH_TOKEN')}" ^`,
      `    --data-urlencode "worktreeId=${env('ORCA_WORKTREE_ID')}" ^`,
      `    --data-urlencode "env=${env('ORCA_AGENT_HOOK_ENV')}" ^`,
      `    --data-urlencode "version=${env('ORCA_AGENT_HOOK_VERSION')}" ^`,
      ...curlExtraFormLines,
      '    --data-urlencode "payload@-" >nul 2>nul'
    ].join('\r\n')
  // Helper runs before endpoint load so cmd never opens endpoint.cmd on the normal path.
  // Qualify curl in the fallback to prevent repo-local payload interception.
  return [
    ...(isWindowsHookHelperPostSupported() ? buildWindowsNativeHookRunLines(postArgs) : []),
    WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
    ...buildWindowsHookCoordinateGuardLines(),
    ...(options.fallbackBeforeCurl ?? []),
    'set "ORCA_HOOK_CURL_CFG="',
    `if defined ORCA_AGENT_HOOK_CURL_CONFIG if exist "${env('ORCA_AGENT_HOOK_CURL_CONFIG')}" set "ORCA_HOOK_CURL_CFG=${env('ORCA_AGENT_HOOK_CURL_CONFIG')}"`,
    'if defined ORCA_HOOK_CURL_CFG (',
    invoke(`-K "${env('ORCA_HOOK_CURL_CFG')}"`),
    ') else (',
    invoke(`-H "X-Orca-Agent-Hook-Token: ${env('ORCA_AGENT_HOOK_TOKEN')}"`),
    ')',
    ...(options.fallbackAfterCurl ?? [])
  ].join('\r\n')
}
