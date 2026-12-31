import { ORCA_SCRUB_SAFE_PANE_ENV } from '#shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { openCodeTuiPluginDirName } from '#shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES } from '../../antigravity/hooks/hook-events'
import { ANTIGRAVITY_TUI_STATE_SCRIPT_NAMES } from '../../antigravity/hooks/tui-state-settings'
import {
  CURSOR_HOOK_RESPONSE_ENV,
  CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME
} from '../../cursor/hook-script'
import { DSH_HOOK_MARKERS } from '../../dsh/dsh-home-patch'
import { DSH_MANAGED_HOOKS_FILE_NAME } from '../../dsh/hook-settings'
import { HERMES_PLUGIN_NAME } from '../../hermes/hermes-managed-plugin-source'
import { KIMI_MANAGED_HOOK_MARKERS } from '../../kimi/kimi-hook-config-toml'
import { VIBE_MANAGED_HOOK_MARKERS } from './mistral-vibe/vibe-hook-config-toml'
import { MUSE_MANAGED_HOOK_ENV_VARS } from '../../muse/hook-config-json'
import { MUSE_MANAGED_HOOKS_FILE_NAME } from '../../muse/hook-settings'
import { POSIX_HOOK_ASYNC_FLAG } from './commands/posix-hook-command'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './commands/windows-native-hook-executable'
import {
  OPENCODE_MARKER,
  OPENCODE_PLUGIN_FILES,
  PI_EXTENSION_FILES
} from './opencode-pi-plugin-hook-files'
import { HOOK_PARENT_CAPTURE } from './scripts/hook-process-capture'
import { MANAGED_HOOK_SCRIPTS_DIR_NAME } from './scripts/managed-hook-script-path'
import { escapeRegex } from '#shared/text/regex-escaping'

export type LocalAgentHookFootprint = 'absent' | 'present' | 'unknown'

const MAX_ENCODED_COMMANDS = 16
const MAX_ENCODED_COMMAND_BYTES = 65_536
const UTF16LE_DECODER = new TextDecoder('utf-16le', { fatal: true })
const ENCODED_COMMAND_RE =
  /-encodedcommand(?=[=\s"'\\,}\]]|$)(?:[\s=]+(?:\\?["'])?((?:\\\/|[^\s"'\\,}\]])*))?/gi
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const ORCA_HOOK_SCRIPT_RE = new RegExp(
  `(?:^|[\\\\/])${MANAGED_HOOK_SCRIPTS_DIR_NAME}[\\\\/]+[^\\\\/\\s"']`,
  'i'
)
export const OPENCODE_PLUGIN_ENTRIES = OPENCODE_PLUGIN_FILES.flatMap((file) => [
  file,
  openCodeTuiPluginDirName(file)
])
const WHOLE_NAME_MARKERS = [
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME,
  CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME,
  ...ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES,
  ...ANTIGRAVITY_TUI_STATE_SCRIPT_NAMES,
  MUSE_MANAGED_HOOKS_FILE_NAME,
  DSH_MANAGED_HOOKS_FILE_NAME,
  HERMES_PLUGIN_NAME,
  ...OPENCODE_PLUGIN_ENTRIES,
  ...PI_EXTENSION_FILES,
  ORCA_SCRUB_SAFE_PANE_ENV,
  CURSOR_HOOK_RESPONSE_ENV,
  HOOK_PARENT_CAPTURE.split('=')[0],
  ...MUSE_MANAGED_HOOK_ENV_VARS.filter((name) => name.startsWith('ORCA_')),
  ...DSH_HOOK_MARKERS.filter((marker) => !marker.startsWith('#')),
  'ORCA_ANTIGRAVITY_EVENT',
  'ORCA_COPILOT_HOOK_EVENT'
]
const PREFIX_MARKERS = [OPENCODE_MARKER, 'orca-agent-status', 'orca-agent-hook-form=']
const alternation = (values: readonly string[]): string =>
  [...new Set(values.map((value) => escapeRegex(value.toLowerCase())))].join('|')
const NAME_MARKER_RE = new RegExp(
  `(?<![a-z0-9_-])(?:(?:${alternation(WHOLE_NAME_MARKERS)})(?![a-z0-9_-])|${alternation(PREFIX_MARKERS)})`,
  'i'
)
const BLOCK_MARKERS = [
  POSIX_HOOK_ASYNC_FLAG.trim(),
  ...Object.values(KIMI_MANAGED_HOOK_MARKERS),
  ...Object.values(VIBE_MANAGED_HOOK_MARKERS),
  ...DSH_HOOK_MARKERS.filter((marker) => marker.startsWith('#')),
  '# BEGIN ORCA AGENT STATUS HOOKS',
  '# END ORCA AGENT STATUS HOOKS'
].map((marker) => marker.toLowerCase())

export const hasMarker = (text: string): boolean =>
  ORCA_HOOK_SCRIPT_RE.test(text) ||
  NAME_MARKER_RE.test(text) ||
  BLOCK_MARKERS.some((marker) => text.includes(marker))

function decodeEncodedCommand(token: string | undefined): string | null {
  const normalized =
    token && token.length <= MAX_ENCODED_COMMAND_BYTES ? token.replaceAll('\\/', '/') : ''
  if (!normalized || normalized.length % 4 !== 0 || !BASE64_RE.test(normalized)) {
    return null
  }
  const bytes = Buffer.from(normalized, 'base64')
  if (bytes.length === 0 || bytes.length % 2 !== 0) {
    return null
  }
  try {
    const decoded = UTF16LE_DECODER.decode(bytes)
    return decoded.includes('\0') ? null : decoded
  } catch {
    return null
  }
}

export function scanText(text: string): LocalAgentHookFootprint {
  if (hasMarker(text.toLowerCase())) {
    return 'present'
  }
  let result: LocalAgentHookFootprint = 'absent'
  let count = 0
  for (const [, token] of text.matchAll(ENCODED_COMMAND_RE)) {
    count += 1
    if (count > MAX_ENCODED_COMMANDS) {
      return 'unknown'
    }
    const decoded = decodeEncodedCommand(token)
    if (decoded === null) {
      result = 'unknown'
    } else if (hasMarker(decoded.toLowerCase())) {
      return 'present'
    }
  }
  return result
}
