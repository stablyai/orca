// Kept apart from codex-structured-read-only so launch resolution skips the approval allow-list.
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'

/** A reply-only run's tools and configured hooks, off for its thread. */
const REPLY_ONLY_FEATURES_OFF = Object.fromEntries(
  [
    'hooks',
    'shell_tool',
    'unified_exec',
    'view_image',
    'image_generation',
    'apps',
    'browser_use',
    'in_app_browser',
    'computer_use',
    'multi_agent',
    'memories'
  ].map((feature) => [`features.${feature}`, false])
)

/** Plugins, web search and, for a reply-only run, every tool off. MCP servers are turned off once
 *  the app-server says which it has (`codexReadOnlyMcpOff`). */
export function codexReadOnlyThreadConfig(
  mode: ReadOnlySessionMode = 'look-around'
): Record<string, unknown> {
  return {
    'features.plugins': false,
    web_search: 'disabled',
    // On Windows, disable login shells so Codex wraps PowerShell commands with -NoProfile.
    ...(process.platform === 'win32' ? { allow_login_shell: false } : {}),
    ...(mode === 'reply-only' ? REPLY_ONLY_FEATURES_OFF : {})
  }
}
