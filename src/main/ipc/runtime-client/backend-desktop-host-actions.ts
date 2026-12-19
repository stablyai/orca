import { shell } from 'electron'
import type {
  BackendRuntimeCoreIpcHostParams,
  JiraImageGrantSnapshot
} from '../../../shared/backend/backend-runtime-contract'
import type { BackendWindowHostAction } from '../../../shared/backend/backend-window-host-contract'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { applySavedProxySettings } from '../../host/desktop-http-relay'
import { broadcastWhenWslDistroRunning } from '../preflight/preflight-wsl-refusal-retry'

export type DesktopWindowHostActionHandler = (action: BackendWindowHostAction) => Promise<unknown>
export type DesktopSettingsSnapshotHandler = (settings: Readonly<GlobalSettings>) => void

let windowHostActionHandler: DesktopWindowHostActionHandler | null = null
let settingsSnapshotHandler: DesktopSettingsSnapshotHandler | null = null

export function setDesktopWindowHostActionHandler(
  handler: DesktopWindowHostActionHandler | null
): void {
  windowHostActionHandler = handler
}

export function setDesktopSettingsSnapshotHandler(
  handler: DesktopSettingsSnapshotHandler | null
): void {
  settingsSnapshotHandler = handler
}

export function maybeBroadcastWslRetry(result: unknown, arg: unknown, key: string): void {
  if (
    typeof result === 'object' &&
    result !== null &&
    'refusedWslDistro' in result &&
    typeof result.refusedWslDistro === 'string' &&
    typeof arg === 'object' &&
    arg !== null &&
    'repoId' in arg &&
    typeof arg.repoId === 'string' &&
    arg.repoId
  ) {
    broadcastWhenWslDistroRunning(result.refusedWslDistro, `${key}:${arg.repoId}`)
  }
}

export async function handleDesktopHostAction(
  parsed: Exclude<BackendRuntimeCoreIpcHostParams, { op: 'send' }>,
  onJiraGrants?: (grants: JiraImageGrantSnapshot[]) => void
): Promise<unknown> {
  if (parsed.op === 'window') {
    return windowHostActionHandler ? windowHostActionHandler(parsed.action) : null
  }
  if (parsed.op === 'rewatchMountedPaths') {
    const { rewatchLocalRootAfterRemount } =
      await import('../filesystem/watchers/filesystem-watcher-local-subscription')
    await Promise.all(parsed.paths.map(rewatchLocalRootAfterRemount))
    return null
  }
  if (parsed.op === 'trash') {
    await shell.trashItem(parsed.path)
    return null
  }
  if (parsed.op === 'jiraGrant') {
    onJiraGrants?.(parsed.grants)
    return null
  }
  if (parsed.op === 'settingsSnapshot') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend pushes its GlobalSettings snapshot over the private control channel.
    settingsSnapshotHandler?.(parsed.settings as unknown as Readonly<GlobalSettings>)
    return null
  }
  await applySavedProxySettings(parsed)
  return null
}
