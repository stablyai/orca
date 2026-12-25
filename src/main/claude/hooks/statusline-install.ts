import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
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

// The marker distinguishes a user-deleted statusline from a first install.
export function installClaudeManagedStatusLine(
  config: HooksConfig,
  settings: ClaudeCompatibleHookSettings,
  options?: { onCommitMarker?: (commit: () => void) => void }
): HooksConfig {
  const scriptFileName = getStatusLineScriptFileName(settings)
  const markerPath = getStatusLineInstallMarkerPath(settings)
  const slot = getStatusLineSlotState(config, scriptFileName)
  if (slot === 'user' || (slot === 'empty' && existsSync(markerPath))) {
    return config
  }
  const scriptPath = getStatusLineScriptPath(settings)
  writeManagedScript(scriptPath, getManagedStatusLineScript('local'))
  const next = applyManagedStatusLine(
    config,
    getManagedStatusLineCommand(scriptPath),
    scriptFileName
  )
  const writeMarker = (): void => {
    try {
      writeFileSync(markerPath, '')
    } catch {
      // Marker failure may cause a later user deletion to be reinstalled.
    }
  }
  if (options?.onCommitMarker) {
    options.onCommitMarker(writeMarker)
  } else {
    writeMarker()
  }
  return next
}

// Older CLIs reject statusLine; clear the marker so an upgrade can reinstall it.
export function retireClaudeManagedStatusLine(
  config: HooksConfig,
  settings: ClaudeCompatibleHookSettings,
  options?: { onCommitMarker?: (commit: () => void) => void }
): HooksConfig {
  const { config: next, changed } = removeManagedStatusLine(
    config,
    getStatusLineScriptFileName(settings)
  )
  if (changed) {
    const clearMarker = (): void => {
      try {
        rmSync(getStatusLineInstallMarkerPath(settings), { force: true })
      } catch {
        // A stale marker can suppress reinstall after an upgrade.
      }
    }
    if (options?.onCommitMarker) {
      options.onCommitMarker(clearMarker)
    } else {
      clearMarker()
    }
  }
  return next
}
