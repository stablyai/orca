/** Orca's Claude status hooks as a plugin folder, for a Claude whose config folder has no Orca hooks. */
export const CLAUDE_HOOK_PLUGIN_DIR_ENV = 'ORCA_CLAUDE_HOOK_PLUGIN_DIR'

export const CLAUDE_HOOK_PLUGIN_NAME = 'orca-status-hooks'

// Base64 of `$ProgressPreference=`, which every Orca -EncodedCommand hook starts with.
const ORCA_ENCODED_HOOK_LEAD = 'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9'

/** Matches any Orca-managed hook command in a settings file: script paths with either separator (JSON-escaped), the native .exe, encoded PowerShell.
 * Orca's statusLine must not match: it shares the script folder, and its command embeds an encoded branch run from `${SYSTEMROOT-}/System32`. */
export const CLAUDE_MANAGED_HOOK_COMMAND_PATTERN = String.raw`\.orca.{1,2}agent-hooks.{1,2}claude-hook\.|orca-agent-hook\.exe|[^}]/System32/[^}]*-EncodedCommand ${ORCA_ENCODED_HOOK_LEAD}`

/** The same rule for findstr, which has no alternation or `{1,2}`. */
export const CLAUDE_MANAGED_HOOK_FINDSTR_PATTERNS = [
  '[.]orca.agent-hooks.claude-hook[.]',
  '[.]orca..agent-hooks..claude-hook[.]',
  'orca-agent-hook[.]exe',
  `[^}]/System32/[^}]*-EncodedCommand ${ORCA_ENCODED_HOOK_LEAD}`
]

/** Lifts the prompts Claude Code keeps under --dangerously-skip-permissions: removals such as `rm`, and with
 *  Claude in Chrome the safety check, prompt and site permissions for actions in every connected browser.
 *  Claude ignores it while any PermissionRequest hook is set, Orca's included. */
export const CLAUDE_PERMISSION_GUARD_SKIP_ENV = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'

/** Orca's PermissionRequest hook alone. Every Claude launch loads it unless that variable takes effect there, and
 *  it answers only while Claude's settings lack the hook, so a session keeps it when the settings drop it. */
export const CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV = 'ORCA_CLAUDE_PERMISSION_HOOK_PLUGIN_DIR'

export const CLAUDE_PERMISSION_HOOK_PLUGIN_NAME = 'orca-permission-hooks'

/** In that plugin: Claude's options that take the next word, one per line, for the shells' claude functions. */
export const CLAUDE_VALUE_OPTIONS_FILE = 'value-options'

/** In that plugin: when PowerShell's claude function loads it. */
export const CLAUDE_PERMISSION_LAUNCH_SCRIPT = 'launch.ps1'

/** Set on a pane whose launch must not use that variable (it is off for this agent, a team blocks full access,
 *  or Claude runs as root), whatever the user's shell exports later. */
export const CLAUDE_KEEP_PERMISSION_HOOK_ENV = 'ORCA_CLAUDE_KEEP_PERMISSION_HOOK'

const JSON_STRING_BODY = String.raw`([^"\\]|\\.)*`

/** JSON text whose brackets close again, up to `depth` levels in; strings are skipped whole. */
function balancedJson(depth: number): string {
  const inner = depth > 0 ? `|[[{]${balancedJson(depth - 1)}[]}]` : ''
  return `([^]["{}]|"${JSON_STRING_BODY}"${inner})*`
}

/** Orca's command as a hook of the PermissionRequest list, in settings JSON whose newlines and tabs were removed. */
export const CLAUDE_MANAGED_PERMISSION_HOOK_PATTERN = [
  String.raw`"PermissionRequest" *: *\[${balancedJson(5)}`,
  String.raw`\{${balancedJson(3)}`,
  String.raw`\[${balancedJson(3)}`,
  String.raw`\{${balancedJson(2)}"${JSON_STRING_BODY}(${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN})`
].join('')
