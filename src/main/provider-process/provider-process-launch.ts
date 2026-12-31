import { removeAppImageRuntimeEnv } from '../pty/shell-startup/appimage-terminal-env'
import { boundWindowsPathEnv } from '../../shared/shell/launch/windows-path-budget'

export type ProviderProcessLaunch = {
  /** Host-local validation after spawn admission. Never sent to the child or daemon. */
  beforeSpawn?: () => Promise<void>
  command: string
  args: string[]
  /** Workspace directory used by the provider process itself. */
  cwd?: string
  /** Overlay on the inherited environment. */
  env?: Record<string, string>
  /** Keys stripped after the overlay. */
  envToDelete?: readonly string[]
}

export function resolveProviderChildEnv(
  launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>,
  baseEnv: NodeJS.ProcessEnv,
  extraEnvToDelete?: readonly string[]
): NodeJS.ProcessEnv {
  const isWin = process.platform === 'win32'
  const overlay = launch.env
  const envToDelete = launch.envToDelete
  const overlayKeys = overlay ? Object.keys(overlay) : undefined
  let omitKeys: Set<string> | null = null
  if (
    (overlayKeys !== undefined && overlayKeys.length > 0) ||
    (envToDelete !== undefined && envToDelete.length > 0) ||
    (extraEnvToDelete !== undefined && extraEnvToDelete.length > 0)
  ) {
    omitKeys = new Set<string>()
    if (overlayKeys) {
      for (let i = 0; i < overlayKeys.length; i += 1) {
        const key = overlayKeys[i]!
        omitKeys.add(isWin ? key.toUpperCase() : key)
      }
    }
    if (envToDelete) {
      for (let i = 0; i < envToDelete.length; i += 1) {
        const key = envToDelete[i]!
        omitKeys.add(isWin ? key.toUpperCase() : key)
      }
    }
    if (extraEnvToDelete) {
      for (let i = 0; i < extraEnvToDelete.length; i += 1) {
        const key = extraEnvToDelete[i]!
        omitKeys.add(isWin ? key.toUpperCase() : key)
      }
    }
  }

  // Copy baseEnv while skipping deleted or overlaid keys (case-insensitive on Windows so `PATH` cannot shadow `Path`).
  const childEnv: NodeJS.ProcessEnv = {}
  const baseKeys = Object.keys(baseEnv)
  for (let i = 0; i < baseKeys.length; i += 1) {
    const key = baseKeys[i]!
    if (omitKeys !== null && omitKeys.has(isWin ? key.toUpperCase() : key)) {
      continue
    }
    childEnv[key] = baseEnv[key]
  }
  if (overlay && overlayKeys && overlayKeys.length > 0) {
    let deletedKeys: Set<string> | null = null
    if (
      (envToDelete !== undefined && envToDelete.length > 0) ||
      (extraEnvToDelete !== undefined && extraEnvToDelete.length > 0)
    ) {
      deletedKeys = new Set<string>()
      if (envToDelete) {
        for (let i = 0; i < envToDelete.length; i += 1) {
          deletedKeys.add(envToDelete[i]!)
        }
      }
      if (extraEnvToDelete) {
        for (let i = 0; i < extraEnvToDelete.length; i += 1) {
          deletedKeys.add(extraEnvToDelete[i]!)
        }
      }
    }
    for (let i = 0; i < overlayKeys.length; i += 1) {
      const key = overlayKeys[i]!
      if (deletedKeys === null || !deletedKeys.has(key)) {
        childEnv[key] = overlay[key]
      }
    }
  }
  removeAppImageRuntimeEnv(childEnv)
  boundWindowsPathEnv(childEnv)
  return childEnv
}
