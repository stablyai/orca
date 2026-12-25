import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  refreshManagedScriptIfPresent,
  restoreManagedScript,
  scriptStillExists
} from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { getManagedStatusLineCommand, getManagedStatusLineScript } from './statusline-script'
import {
  applyManagedStatusLine,
  getStatusLineInstallMarkerPath,
  getStatusLineScriptFileName,
  getStatusLineScriptPath,
  getStatusLineSlotState,
  removeManagedStatusLine,
  type ClaudeCompatibleHookSettings
} from './hook-settings'
import {
  STATUSLINE_STDIN_READER_FILE_NAME,
  WINDOWS_CLAUDE_STATUSLINE_STDIN_READER_SCRIPT
} from './windows-statusline-stdin-reader'

function getStatusLineStdinReaderPath(scriptPath: string): string {
  return join(dirname(scriptPath), STATUSLINE_STDIN_READER_FILE_NAME)
}

/** Refresh an existing statusline script without creating a new install. */
export async function refreshClaudeStatusLineScripts(
  settings: ClaudeCompatibleHookSettings
): Promise<void> {
  const scriptPath = getStatusLineScriptPath(settings)
  // Publish the reader first so a refreshed script never runs without it.
  if (process.platform === 'win32' && (await scriptStillExists(scriptPath))) {
    await restoreManagedScript(
      getStatusLineStdinReaderPath(scriptPath),
      WINDOWS_CLAUDE_STATUSLINE_STDIN_READER_SCRIPT
    )
  }
  await refreshManagedScriptIfPresent(scriptPath, getManagedStatusLineScript('local'))
}

// The marker distinguishes a user-deleted statusline from a first install.
export function installClaudeManagedStatusLine(
  config: HooksConfig,
  settings: ClaudeCompatibleHookSettings
): HooksConfig {
  const scriptFileName = getStatusLineScriptFileName(settings)
  const markerPath = getStatusLineInstallMarkerPath(settings)
  const slot = getStatusLineSlotState(config, scriptFileName)
  if (slot === 'user' || (slot === 'empty' && existsSync(markerPath))) {
    return config
  }
  const scriptPath = getStatusLineScriptPath(settings)
  const scripts = [{ path: scriptPath, content: getManagedStatusLineScript('local') }]
  if (process.platform === 'win32') {
    scripts.unshift({
      path: getStatusLineStdinReaderPath(scriptPath),
      content: WINDOWS_CLAUDE_STATUSLINE_STDIN_READER_SCRIPT
    })
  }
  for (const { path, content } of scripts) {
    writeManagedScript(path, content)
  }
  const next = applyManagedStatusLine(
    config,
    getManagedStatusLineCommand(scriptPath),
    scriptFileName
  )
  try {
    writeFileSync(markerPath, '')
  } catch {
    // Marker failure may cause a later user deletion to be reinstalled.
  }
  return next
}

// Older CLIs reject statusLine; clear the marker so an upgrade can reinstall it.
export function retireClaudeManagedStatusLine(
  config: HooksConfig,
  settings: ClaudeCompatibleHookSettings
): HooksConfig {
  const { config: next, changed } = removeManagedStatusLine(
    config,
    getStatusLineScriptFileName(settings)
  )
  if (changed) {
    try {
      rmSync(getStatusLineInstallMarkerPath(settings), { force: true })
    } catch {
      // A stale marker can suppress reinstall after an upgrade.
    }
  }
  return next
}
