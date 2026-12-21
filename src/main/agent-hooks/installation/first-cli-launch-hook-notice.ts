import {
  isAgentHookInstallFailure,
  readAgentHookAdmission,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getPtyIdForPaneKey } from '../../ipc/pty/pane/key-state'
import { wslLocalPtyPresence } from '../wsl-relay/wsl-local-pty-presence'
import { isHookStartupQuitting } from './agent-hook-birth-proof'

type NoticeSettings = NonNullable<AgentStatusHooksSettings> &
  Partial<Pick<GlobalSettings, 'agentHookAdmission' | 'agentDefaultSurface'>>

export type FirstCliLaunchStore = {
  getSettings: () => NoticeSettings
  updateSettingsAndFlush: (
    updates: Record<string, never>,
    options: {
      notifyListeners: true
      shouldUpdate: (current: NoticeSettings) => boolean
      deriveUpdates: (current: NoticeSettings) => { agentHookAdmission: AgentHookAdmission }
    }
  ) => Promise<unknown>
  isWritesFrozen?: () => boolean
}

type Send = (notice: AgentHookNotice) => unknown

let desktop:
  | { store: FirstCliLaunchStore; sendToPty: (ptyId: string, notice: AgentHookNotice) => unknown }
  | undefined
let settling = false
let globalEdits = 0
// One failure toast per agent per app session; the phase stays armed for a later hook.
const failureShown = new Set<string>()

/** Only the desktop app binds its profile and windows; serve mode and headless hosts never show the notice. */
export function bindFirstCliLaunch(deps: NonNullable<typeof desktop>): void {
  desktop = deps
}

const isAwaitingLaunch = (settings: AgentStatusHooksSettings): boolean =>
  settings ? readAgentHookAdmission(settings)?.phase === 'awaiting_launch' : false

/** Writes only the phase, against the record as the write lands; true only for the committed winner. */
async function settleAwaitingLaunch(
  store: FirstCliLaunchStore,
  accept: (current: NoticeSettings) => boolean = () => true
): Promise<boolean> {
  let won = false
  await store.updateSettingsAndFlush(
    {},
    {
      // Listeners re-read the phase, so the hook server drops its listener once this commits.
      notifyListeners: true,
      shouldUpdate: (current) =>
        isAwaitingLaunch(current) && accept(current) && !isHookStartupQuitting(store),
      deriveUpdates: (current) => {
        won = true
        return { agentHookAdmission: { ...readAgentHookAdmission(current)!, phase: 'settled' } }
      }
    }
  )
  return won
}

/** An admitted live hook from a local terminal pane; remote, WSL guest and chat panes have no local PTY here. */
function noteFirstLocalCliHook(paneKey: string): void {
  const bound = desktop
  const ptyId = getPtyIdForPaneKey(paneKey)
  if (!bound || settling || !ptyId || wslLocalPtyPresence.has(ptyId)) {
    return
  }
  settling = true
  void settleAwaitingLaunch(bound.store)
    .then((won) => won && bound.sendToPty(ptyId, { kind: 'on' }))
    .catch((error: unknown) => console.warn('[agent-hooks] CLI hooks notice failed:', error))
    .finally(() => {
      settling = false
    })
}

/** The hook server's per-event listener: set only while the profile awaits its first CLI hook. */
export function firstLocalCliHookListener(
  settings: AgentStatusHooksSettings
): ((paneKey: string) => void) | undefined {
  return isAwaitingLaunch(settings) ? noteFirstLocalCliHook : undefined
}

/**
 * A desktop Settings edit that installed hooks. Call when it commits; the returned step takes its result.
 * A failure while the first hook is awaited shows its toast; a global switch from Chat to CLI shows the notice.
 */
export function noteAgentHookSettingsEdit(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings
): (
  statuses: readonly AgentHookInstallStatus[],
  failures: readonly AgentHookInstallStatus[],
  send: Send
) => Promise<boolean> {
  const toCli = before.agentDefaultSurface === 'chat' && after.agentDefaultSurface !== 'chat'
  // A later surface edit supersedes this one, so an older result never looks current.
  const edit = before.agentDefaultSurface !== after.agentDefaultSurface ? ++globalEdits : 0
  const claimsFirstLaunch = isAwaitingLaunch(after)
  return async (statuses, failures, send) => {
    const current = store.getSettings()
    if (isAwaitingLaunch(current)) {
      for (const status of failures) {
        if (!failureShown.has(status.agent) && statuses.some((s) => s.agent === status.agent)) {
          failureShown.add(status.agent)
          send({ kind: 'failed', status })
        }
      }
    }
    const stillCli = (settings: NoticeSettings): boolean =>
      edit === globalEdits &&
      settings.agentDefaultSurface !== 'chat' &&
      settings.agentStatusHooksEnabled !== false &&
      statuses.every((status) => isAgentStatusHooksEnabledForAgent(settings, status.agent))
    if (
      !toCli ||
      !statuses.some((status) => status.state === 'installed') ||
      statuses.some(
        (status) => isAgentHookInstallFailure(status) || status.skipReason === 'hooks_disabled'
      ) ||
      !stillCli(current) ||
      // This edit kept the first-launch claim, so it shows the notice only if it settles it.
      (claimsFirstLaunch && !(await settleAwaitingLaunch(store, stillCli)))
    ) {
      return false
    }
    send({ kind: 'on' })
    return true
  }
}

export function resetFirstCliLaunchHookNoticeForTesting(): void {
  desktop = undefined
  settling = false
  failureShown.clear()
}
