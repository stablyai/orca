import { TerminalSpawnDeferredError } from '../../../daemon/admission/terminal-spawn-deferred-error'
import type { IpcMain } from 'electron'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { assertPrivateWslCodexHistoryForRestore } from '../../../codex/history/shared-store/wsl-private-codex-history'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeTerminalResolvePane } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { requestOnReadyRuntimeConnection } from '../connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentManuallyDisconnected } from './runtime-environment-manual-disconnect'
import { runtimeEnvironmentRevisionFailure } from '../requests/runtime-environment-revision-guard'

export type PairedCodexRestorePane = {
  worktreeId: string
  tabId?: string
  leafId?: string
  nestedSshTargetId?: string
  expectedPairingRevision?: number
}

export function registerPairedCodexRestore(
  handle: IpcMain['handle'],
  getUserDataPath: () => string,
  getSettings: () => GlobalSettings
): void {
  handle(
    'runtimeEnvironments:resolvePairedCodexRestore',
    async (_event, pane: PairedCodexRestorePane & { selector: string }) => {
      const settings = getSettings()
      if (process.platform !== 'win32' || settings.codexShareHistoryAcrossAccounts !== false) {
        return null
      }
      const environment = await resolveEnvironment(getUserDataPath(), pane.selector)
      return resolvePairedCodexRestore(environment, settings, pane)
    }
  )
}

export async function resolvePairedCodexRestore(
  environment: KnownRuntimeEnvironment,
  settings: GlobalSettings,
  pane: PairedCodexRestorePane
): Promise<RuntimeTerminalResolvePane | null> {
  if (environment.orcadDeployment?.kind !== 'wsl' || pane.nestedSshTargetId?.trim()) {
    return null
  }
  try {
    await assertPrivateWslCodexHistoryForRestore(settings, {
      runtime: 'wsl',
      wslDistro: environment.orcadDeployment.distro
    })
    return null
  } catch (error) {
    if (!(error instanceof TerminalSpawnDeferredError)) {
      throw error
    }
    const live = await resolveAlreadyLivePane(environment, pane)
    if (!live) {
      throw error
    }
    return live
  }
}

async function resolveAlreadyLivePane(
  environment: KnownRuntimeEnvironment,
  { worktreeId, tabId, leafId, expectedPairingRevision }: PairedCodexRestorePane
): Promise<RuntimeTerminalResolvePane | null> {
  const method = 'terminal.resolvePane'
  if (
    !tabId ||
    !leafId ||
    isRuntimeEnvironmentManuallyDisconnected(environment.id) ||
    runtimeEnvironmentRevisionFailure(environment, expectedPairingRevision, method)
  ) {
    return null
  }
  const response = await requestOnReadyRuntimeConnection<{ terminal: RuntimeTerminalResolvePane }>(
    environment.id,
    getPreferredPairedRuntimeConnection(environment),
    method,
    { paneKey: makePaneKey(tabId, leafId), worktreeId },
    2_000
  ).catch(() => null)
  if (response?.ok !== true || response._meta.runtimeId !== environment.runtimeId) {
    return null
  }
  const { terminal } = response.result
  return terminal?.connected === true &&
    terminal.handle &&
    terminal.ptyId &&
    terminal.tabId === tabId &&
    terminal.leafId === leafId &&
    terminal.worktreeId === worktreeId
    ? terminal
    : null
}
