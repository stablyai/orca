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

/** Sends the notice; true once its window got it. */
type Send = (notice: AgentHookNotice) => boolean

let desktop:
  | {
      store: FirstCliLaunchStore
      sendToPty: (ptyId: string, notice: AgentHookNotice) => boolean
    }
  | undefined
let settling = false
let globalEdits = 0

/** Only the desktop app binds its profile and windows; serve mode and headless hosts never show the notice. */
export function bindFirstCliLaunch(deps: NonNullable<typeof desktop>): void {
  desktop = deps
}

const isAwaitingLaunch = (settings: AgentStatusHooksSettings): boolean =>
  settings ? readAgentHookAdmission(settings)?.phase === 'awaiting_launch' : false

/**
 * Claims the one-time notice as the write lands, sending it then; true only for the committed winner.
 * A window gone by then leaves the claim open for a later hook.
 */
async function claimAwaitingLaunch(
  store: FirstCliLaunchStore,
  deliver: () => boolean,
  accept: (current: NoticeSettings) => boolean = () => true
): Promise<boolean> {
  let won = false
  await store.updateSettingsAndFlush(
    {},
    {
      // Listeners re-read the phase, so the hook server drops its listener once this commits.
      notifyListeners: true,
      shouldUpdate: (current) =>
        isAwaitingLaunch(current) && accept(current) && !isHookStartupQuitting(store) && deliver(),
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
  void claimAwaitingLaunch(bound.store, () => bound.sendToPty(ptyId, { kind: 'on' }))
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
 * A global switch from Chat to CLI that installed every targeted agent shows the notice; that switch or
 * turning hooks on reports the agents whose install failed.
 */
export function noteAgentHookSettingsEdit(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings
): (statuses: readonly AgentHookInstallStatus[], send: Send) => Promise<boolean> {
  const toCli = before.agentDefaultSurface === 'chat' && after.agentDefaultSurface !== 'chat'
  const hooksOn =
    before.agentStatusHooksEnabled === false && after.agentStatusHooksEnabled !== false
  // A later surface or hooks edit supersedes this one, so an older result never looks current.
  const edit =
    before.agentDefaultSurface !== after.agentDefaultSurface || hooksOn ? ++globalEdits : 0
  const claimsFirstLaunch = isAwaitingLaunch(after)
  return async (statuses, send) => {
    const stillOn = (settings: NoticeSettings, agents = statuses): boolean =>
      edit === globalEdits &&
      settings.agentStatusHooksEnabled !== false &&
      agents.every((status) => isAgentStatusHooksEnabledForAgent(settings, status.agent))
    const stillCli = (settings: NoticeSettings): boolean =>
      settings.agentDefaultSurface !== 'chat' && stillOn(settings)
    // An enable that leaves nothing installed failed, as agent-hook-outcomes records it.
    const failed = statuses.filter(
      (status) => isAgentHookInstallFailure(status) || status.state === 'not_installed'
    )
    if (failed.length) {
      return (toCli || hooksOn) && stillOn(store.getSettings(), failed)
        ? send({ kind: 'failed', statuses: failed })
        : false
    }
    if (
      !toCli ||
      statuses.length === 0 ||
      statuses.some((status) => status.state !== 'installed') ||
      !stillCli(store.getSettings())
    ) {
      return false
    }
    const deliver = () => send({ kind: 'on' })
    // This edit kept the first-launch claim, so it shows the notice only as it claims it.
    return claimsFirstLaunch
      ? claimAwaitingLaunch(store, deliver, stillCli).catch((error: unknown) => {
          console.warn('[agent-hooks] CLI hooks notice failed:', error)
          return false
        })
      : deliver()
  }
}

export function resetFirstCliLaunchHookNoticeForTesting(): void {
  desktop = undefined
  settling = false
}
