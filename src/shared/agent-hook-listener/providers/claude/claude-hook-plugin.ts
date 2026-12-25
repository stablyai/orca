/** Orca's Claude status hooks as a plugin folder, for a Claude whose config folder has no Orca hooks. */
export const CLAUDE_HOOK_PLUGIN_DIR_ENV = 'ORCA_CLAUDE_HOOK_PLUGIN_DIR'

export const CLAUDE_HOOK_PLUGIN_NAME = 'orca-status-hooks'

// Base64 of the fixed `$ProgressPreference='SilentlyContinue'; ` lead every Orca -EncodedCommand hook starts with.
const ORCA_ENCODED_HOOK_LEAD =
  'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsA'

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
