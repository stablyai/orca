import {
  CLAUDE_HOOK_PLUGIN_NAME,
  CLAUDE_MANAGED_HOOK_COMMAND_PATTERN,
  CLAUDE_MANAGED_HOOK_FINDSTR_PATTERNS,
  CLAUDE_MANAGED_PERMISSION_HOOK_PATTERN,
  CLAUDE_PERMISSION_HOOK_PLUGIN_NAME
} from '#shared/agent-hook-listener/providers/claude/claude-hook-plugin'

// Claude reloads settings.json while it runs but keeps its plugins, so once Orca's hooks are back there
// both copies fire. Only the plugin's copy gets CLAUDE_PLUGIN_ROOT, and it leaves the event to the other.
// native/windows-agent-hook/src/plugin_copy.rs is the same rule for the .exe hook.
// Most launches load the permission plugin beside the settings copy, and a removed one still runs in open sessions.

export function buildPosixClaudeHookPluginGuardLines(): string[] {
  const settings = '"${CLAUDE_CONFIG_DIR:-${HOME-}/.claude}/settings.json"'
  return [
    'case "${CLAUDE_PLUGIN_ROOT-}" in',
    `  */${CLAUDE_HOOK_PLUGIN_NAME}) ! LC_ALL=C grep -qsE '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' ${settings} || exit 0 ;;`,
    `  */${CLAUDE_PERMISSION_HOOK_PLUGIN_NAME}) [ -f "$CLAUDE_PLUGIN_ROOT/hooks/hooks.json" ] || exit 0`,
    `    ! { tr -d '\\n\\r\\t' <${settings} | LC_ALL=C grep -qE '${CLAUDE_MANAGED_PERMISSION_HOOK_PATTERN}'; } 2>/dev/null || exit 0 ;;`,
    'esac'
  ]
}

// Batch can't tell which event a command belongs to; PowerShell can, and only an approval waits for it.
const WINDOWS_SETTINGS_HOLD_PERMISSION_HOOK = [
  'try {',
  "$settings = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $env:ORCA_CLAUDE_HOOK_CONFIG 'settings.json') -ErrorAction Stop | ConvertFrom-Json;",
  '$rows = ConvertTo-Json -Depth 20 -Compress @($settings.hooks.PermissionRequest);',
  `if ($rows -match '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}') { exit 0 }`,
  '} catch { }; exit 1'
].join(' ')

export function buildWindowsClaudeHookPluginGuardLines(): string[] {
  const patterns = CLAUDE_MANAGED_HOOK_FINDSTR_PATTERNS.map((pattern) => `/C:"${pattern}"`)
  const isPlugin = (name: string): string => `"%CLAUDE_PLUGIN_ROOT:~-${name.length}%"=="${name}"`
  return [
    // cmd misparses a `%NAME:~-n%` line when NAME is undefined.
    'if not defined CLAUDE_PLUGIN_ROOT goto :orca_claude_hook_post',
    'set "ORCA_CLAUDE_HOOK_CONFIG=%USERPROFILE%\\.claude"',
    'if defined CLAUDE_CONFIG_DIR set "ORCA_CLAUDE_HOOK_CONFIG=%CLAUDE_CONFIG_DIR%"',
    `if /i ${isPlugin(CLAUDE_PERMISSION_HOOK_PLUGIN_NAME)} goto :orca_claude_permission_plugin`,
    `if /i not ${isPlugin(CLAUDE_HOOK_PLUGIN_NAME)} goto :orca_claude_hook_post`,
    // findstr garbles non-ASCII paths in its arguments, so it only gets the bare file name.
    'pushd "%ORCA_CLAUDE_HOOK_CONFIG%" 2>nul || goto :orca_claude_hook_post',
    `"%SystemRoot%\\System32\\findstr.exe" /R ${patterns.join(' ')} settings.json >nul 2>nul && (popd & exit /b 0)`,
    'popd',
    'goto :orca_claude_hook_post',
    ':orca_claude_permission_plugin',
    'if not exist "%CLAUDE_PLUGIN_ROOT%\\hooks\\hooks.json" exit /b 0',
    // stdin holds the event the post below still has to read.
    `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command "${WINDOWS_SETTINGS_HOLD_PERMISSION_HOOK}" <nul >nul 2>nul && exit /b 0`,
    ':orca_claude_hook_post'
  ]
}
