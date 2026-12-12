import { createHash } from 'node:crypto'
import {
  appProfileAgentHomeDir,
  defaultAgentHomeDir
} from '../../../shared/app-profiles/app-profile-homes'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveClaudeGlobalConfigFileAsync } from './claude-folder-trust-file-async'
import { claudeVersionReaches } from '../cli-capabilities/claude-hook-event-versions'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'

export const CLAUDE_DIFF_PANEL_FIRST_VERSION = '2.1.260'

// Claude uses a lower width threshold after the user has opened the panel.
const AUTO_OPEN_MIN_COLUMNS = 144
const REOPEN_MIN_COLUMNS = 110

// Claude keys built-in plugin stores by the first 12 SHA-256 hex digits.
const DIFF_PANEL_PLUGIN_ID = 'cc-plugin-diff@builtin'

export function claudeDiffPanelStorePath(configDir: string): string {
  const hash = createHash('sha256').update(DIFF_PANEL_PLUGIN_ID).digest('hex').slice(0, 12)
  return join(configDir, 'plugins', 'store', `cc-plugin-diff_builtin-${hash}.json`)
}

async function readJsonObject(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = parseJsonWithoutByteOrderMark(await readFile(path, 'utf8'))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

export type ClaudeDiffPanelAutoOpenInput = {
  configDirEnv: string | undefined
  version: string | null
  /** Unknown width skips the width gate. */
  cols: number | null
  home?: string
  platform?: NodeJS.Platform
}

export async function readClaudeDiffPanelPreference(
  input: Pick<ClaudeDiffPanelAutoOpenInput, 'configDirEnv' | 'home' | 'platform'>
): Promise<boolean | undefined> {
  const home = input.home ?? homedir()
  const configDir =
    input.configDirEnv ??
    (input.home ? join(input.home, '.claude') : defaultAgentHomeDir('CLAUDE_CONFIG_DIR', '.claude'))
  const store = await readJsonObject(claudeDiffPanelStorePath(configDir))
  // Older releases saved the preference globally; the plugin migrates it only without a store value.
  const globalConfig = await resolveClaudeGlobalConfigFileAsync({
    env: {
      // A profile's Claude folder holds its own legacy file.
      CLAUDE_CONFIG_DIR:
        input.configDirEnv ??
        (input.home ? undefined : appProfileAgentHomeDir('CLAUDE_CONFIG_DIR')),
      CLAUDE_CODE_CUSTOM_OAUTH_URL: process.env.CLAUDE_CODE_CUSTOM_OAUTH_URL
    },
    homeDir: home,
    style: (input.platform ?? process.platform) === 'win32' ? 'win32' : 'posix'
  })
  return asBoolean(store?.open) ?? asBoolean((await readJsonObject(globalConfig))?.diffSidebarOpen)
}

export async function claudeDiffPanelMayAutoOpen(
  input: ClaudeDiffPanelAutoOpenInput
): Promise<boolean> {
  if (!claudeVersionReaches(input.version, CLAUDE_DIFF_PANEL_FIRST_VERSION)) {
    return false
  }
  const configDir =
    input.configDirEnv ??
    (input.home ? join(input.home, '.claude') : defaultAgentHomeDir('CLAUDE_CONFIG_DIR', '.claude'))
  const settings = await readJsonObject(join(configDir, 'settings.json'))
  // The diff panel requires Claude's fullscreen renderer.
  if (settings?.tui === 'default') {
    return false
  }
  const preference = await readClaudeDiffPanelPreference(input)
  if (preference === false) {
    return false
  }
  const minColumns = preference === true ? REOPEN_MIN_COLUMNS : AUTO_OPEN_MIN_COLUMNS
  return input.cols === null || input.cols >= minColumns
}
