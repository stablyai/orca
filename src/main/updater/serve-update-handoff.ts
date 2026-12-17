import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { BROWSER_SIDECAR_OWNER_ENV } from '../../shared/browser/runtime/browser-sidecar-lifetime'
import { app } from 'electron'
import { quitProcess } from '../startup/quit/process-quit-request'
import { markBrowserEngineSidecarLaunch } from '../runtime/rpc/callers/browser-engine-sidecar-launch'
import {
  SERVE_APPIMAGE_RELAUNCH_ENV,
  SERVE_UPDATE_HANDOFF_PATH_ENV,
  getServeUpdateHandoffPath,
  parseServeUpdateHandoffState,
  type ServeSupervisorMessage,
  type ServeUpdateHandoffState
} from '../../shared/remote-runtime/serve-supervisor/serve-update-handoff'
import { isSameUserDataPath } from '../../shared/remote-runtime/serve-supervisor/serve-user-data-path'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

function getConfiguredHandoffPath(): string | null {
  const configuredPath = process.env[SERVE_UPDATE_HANDOFF_PATH_ENV]
  if (!configuredPath) {
    return null
  }
  const expectedPath = getServeUpdateHandoffPath(getCanonicalUserDataPath())
  return basename(configuredPath) === basename(expectedPath) &&
    isSameUserDataPath(dirname(configuredPath), dirname(expectedPath))
    ? expectedPath
    : null
}

// Read once and cleared so agents and nested `orca serve` launches do not inherit the claim.
const appImageRelaunchTarget = process.env[SERVE_APPIMAGE_RELAUNCH_ENV]
delete process.env[SERVE_APPIMAGE_RELAUNCH_ENV]
// electron-updater replaces APPIMAGE; only the file the supervisor watches leads to a restart.
const isAppImageRelaunchSupervised =
  process.platform === 'linux' &&
  Boolean(appImageRelaunchTarget) &&
  appImageRelaunchTarget === process.env.APPIMAGE

export function hasServeUpdateSupervisor(): boolean {
  return (
    isAppImageRelaunchSupervised ||
    (process.platform === 'darwin' && getConfiguredHandoffPath() !== null)
  )
}

// electron-updater runs a just-installed AppImage once with this flag; that run must not launch Orca.
export function exitIfAppImagePostInstall(): boolean {
  if (process.platform === 'linux' && process.env.APPIMAGE_EXIT_AFTER_INSTALL === 'true') {
    app.exit(0)
    return true
  }
  return false
}

export function requestServeUpdateHandoff(targetVersion: string): boolean {
  const handoffPath = getConfiguredHandoffPath()
  if (!handoffPath || !targetVersion) {
    return false
  }
  return writeHandoffState(handoffPath, {
    schemaVersion: 1,
    phase: 'install-requested',
    fromVersion: app.getVersion(),
    targetVersion,
    servingPid: process.pid
  })
}

export function failServeUpdateHandoff(reason: string): void {
  const handoffPath = getConfiguredHandoffPath()
  if (!handoffPath) {
    return
  }
  try {
    const state = parseServeUpdateHandoffState(JSON.parse(readFileSync(handoffPath, 'utf8')))
    if (state?.phase !== 'install-requested' || state.servingPid !== process.pid) {
      return
    }
    writeHandoffState(handoffPath, { ...state, phase: 'failed', reason })
  } catch {
    // The updater already reports the primary failure; a missing handoff file needs no second error.
  }
}

export function notifyServeSupervisorReady(runtimeId: string): void {
  if (!process.send || process.connected === false) {
    return
  }
  const message: ServeSupervisorMessage = {
    type: 'orca:serve-ready',
    version: app.getVersion(),
    runtimeId
  }
  try {
    process.send(message)
  } catch {
    // The disconnect listener owns parent-loss recovery; readiness reporting must not throw through startup.
  }
}

export function installServeSupervisorDisconnectQuit(
  isServeMode: boolean,
  parent: {
    connected?: boolean
    once(event: 'disconnect', listener: () => void): unknown
    off(event: 'disconnect', listener: () => void): unknown
  } = process
): () => void {
  const isBrowserSidecar = process.env[BROWSER_SIDECAR_OWNER_ENV] === '1'
  delete process.env[BROWSER_SIDECAR_OWNER_ENV]
  if (isBrowserSidecar && isServeMode) {
    markBrowserEngineSidecarLaunch()
  }
  // A Windows supervisor has no signal to send, so it stops its server by disconnecting.
  const windowsSupervisor = process.platform === 'win32' && parent.connected === true
  if (!isServeMode || (!isBrowserSidecar && !hasServeUpdateSupervisor() && !windowsSupervisor)) {
    return () => undefined
  }
  const quit = (): void => quitProcess()
  parent.once('disconnect', quit)
  if (isBrowserSidecar && parent.connected !== true) {
    quit()
  }
  return () => parent.off('disconnect', quit)
}

export function getServeUpdateHandoffFailure(): {
  reason: string
  targetVersion: string
} | null {
  const handoffPath = getConfiguredHandoffPath()
  if (!handoffPath) {
    return null
  }
  try {
    const state = parseServeUpdateHandoffState(JSON.parse(readFileSync(handoffPath, 'utf8')))
    if (state?.phase !== 'failed') {
      return null
    }
    if (state.targetVersion === app.getVersion()) {
      unlinkSync(handoffPath)
      return null
    }
    return { reason: state.reason, targetVersion: state.targetVersion }
  } catch {
    return null
  }
}

function writeHandoffState(path: string, state: ServeUpdateHandoffState): boolean {
  const temporaryPath = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temporaryPath, JSON.stringify(state), { mode: 0o600 })
    renameSync(temporaryPath, path)
    return true
  } catch {
    return false
  }
}
