import { ipcMain } from 'electron'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { CodexAccountAddTarget } from '../../codex-accounts/account-management/codex-account-service-types'
import type { CodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { broadcastCodexPendingLoginUrl } from './codex-pending-login-url-broadcast'
import { openAccountSignInLink } from './account-sign-in-link-opener'
import { listRecordedCodexPaneLanes } from '../../codex/configuration/homes/codex-pane-account-registry'
import {
  forgetStaleCodexPanes,
  listStaleCodexPanes
} from '../../codex/configuration/homes/codex-stale-pane-accounts'
import { getDefaultWslDistro } from '../../wsl/discovery/distro-catalog'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { readWslGuestProcessTable } from '../../wsl/execution/wsl-guest-process-table'
import { wslGuestPaneShowsAgent } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-guest-foreground'
import { ptyPaneKey } from '../../pty/pane/key-state'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerCodexAccountHandlers(
  codexAccounts: CodexAccountService,
  getSettings?: () => GlobalSettings,
  ipc: IpcHandleRegistrar = ipcMain,
  options: { registerStartupListeners?: boolean } = {}
): void {
  if (options.registerStartupListeners !== false) {
    // Settings reads the current link on mount; broadcasts carry later changes.
    codexAccounts.onPendingLoginUrlChanged(broadcastCodexPendingLoginUrl)
    codexAccounts.setWslLoginUrlOpener((url) => openAccountSignInLink('codex', url))
  }
  const stalePanes = (ptyIds: string[], settings: GlobalSettings) =>
    listStaleCodexPanes({ ptyIds, settings })
  ipc.handle('codexAccounts:listStalePanes', (_event, args: { ptyIds?: unknown }) => {
    const settings = getSettings?.()
    if (!settings || !Array.isArray(args?.ptyIds)) {
      return []
    }
    const ids = args.ptyIds.filter((id): id is string => typeof id === 'string')
    return stalePanes(ids, settings).map(({ selectionKey: _lane, ...pane }) => pane)
  })
  ipc.handle('codexAccounts:listWslForegroundPanes', async (_event, args: { ptyIds?: unknown }) => {
    const settings = getSettings?.()
    if (process.platform !== 'win32' || !settings || !Array.isArray(args?.ptyIds)) {
      return {}
    }
    const ptyIds = args.ptyIds.filter((id): id is string => typeof id === 'string')
    const stale = stalePanes(ptyIds, settings)
    const answers = Object.fromEntries(ptyIds.map((id) => [id, false]))
    const byDistro = Map.groupBy(stale, ({ ptyId, selectionKey: lane }) => {
      delete answers[ptyId]
      if (!lane.startsWith('wsl:')) {
        return null
      }
      return lane === 'wsl:__default__' ? getDefaultWslDistro() : lane.slice(4)
    })
    await Promise.all(
      [...byDistro].map(async ([distro, panes]) => {
        if (!distro) {
          return
        }
        const blocked = await blockedWslDistroForPath('', distro, { leaseMs: 0 })
        const rows = blocked ? null : await readWslGuestProcessTable(distro)
        for (const { ptyId } of panes) {
          const key = ptyPaneKey.get(ptyId)
          if (blocked?.state === 'stopped') {
            answers[ptyId] = false
          } else if (rows && key) {
            answers[ptyId] = wslGuestPaneShowsAgent(rows, key, 'codex')
          }
        }
      })
    )
    return answers
  })
  ipc.handle('codexAccounts:listRecordedPaneLanes', (_event, args: { ptyIds?: unknown }) => {
    if (!Array.isArray(args?.ptyIds)) {
      return {}
    }
    return listRecordedCodexPaneLanes(
      args.ptyIds.filter((ptyId): ptyId is string => typeof ptyId === 'string')
    )
  })
  ipc.handle('codexAccounts:forgetStalePanes', (_event, args: { ptyIds?: unknown }) => {
    if (!Array.isArray(args?.ptyIds)) {
      return
    }
    forgetStaleCodexPanes(args.ptyIds.filter((ptyId): ptyId is string => typeof ptyId === 'string'))
  })
  ipc.handle('codexAccounts:list', () => codexAccounts.listAccounts())
  ipc.handle('codexAccounts:add', (_event, args?: CodexAccountAddTarget) =>
    codexAccounts.addAccount(args)
  )
  ipc.handle('codexAccounts:cancelPendingLogin', () => codexAccounts.cancelPendingLogin())
  ipc.handle('codexAccounts:pendingLoginUrl', () => codexAccounts.getPendingLoginUrl())
  ipc.handle(
    'codexAccounts:reauthenticate',
    (_event, args: { accountId: string; activateIfSelectionWasEmpty?: boolean }) =>
      codexAccounts.reauthenticateAccount(args.accountId, {
        activateIfSelectionWasEmpty: args.activateIfSelectionWasEmpty === true
      })
  )
  ipc.handle('codexAccounts:remove', (_event, args: { accountId: string }) =>
    codexAccounts.removeAccount(args.accountId)
  )
  ipc.handle(
    'codexAccounts:rename',
    (_event, args: { accountId: string; displayName: string | null }) =>
      codexAccounts.renameAccount(args.accountId, args.displayName)
  )
  ipc.handle(
    'codexAccounts:select',
    (_event, args: { accountId: string | null } & CodexAccountSelectionTarget) => {
      if (!args.runtime) {
        // Legacy renderers omit runtime; infer it from the account so valid WSL selection still works.
        return codexAccounts.selectAccount(args.accountId)
      }
      return codexAccounts.selectAccountForTarget(args.accountId, args)
    }
  )
}
