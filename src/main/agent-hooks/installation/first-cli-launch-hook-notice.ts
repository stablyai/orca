import {
  readAgentHookAdmission,
  type AgentHookAdmission,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  failedAgentHooks,
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { nativeChatPreferenceFor } from '../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getPtyIdForPaneKey, reattachedPtys } from '../../ipc/pty/pane/key-state'
import { windowHearsPty } from '../../runtime/client/events/window-relay-guard'
import { wslLocalPtyPresence } from '../wsl-relay/wsl-local-pty-presence'
import { isHookStartupQuitting } from './agent-hook-birth-proof'

type NoticeSettings = NonNullable<AgentStatusHooksSettings> &
  Partial<
    Pick<GlobalSettings, 'agentHookAdmission' | 'agentDefaultSurface' | 'nativeChatProviders'>
  >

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
  | {
      store: FirstCliLaunchStore
      sendToPty: (ptyId: string, notice: AgentHookNotice) => unknown
    }
  | undefined
let settling = false
let globalEdits = 0
// A rejected save waits before the next hook may retry it, so a failing disk is not hit per event.
const FIRST_RETRY_MS = 1000
const MAX_RETRY_MS = 5 * 60_000
let retryDelayMs = 0
let retryAt = 0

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
function noteFirstLocalCliHook(paneKey: string, agent?: AgentHookWriteTarget): void {
  const bound = desktop
  const ptyId = getPtyIdForPaneKey(paneKey)
  if (
    !bound ||
    settling ||
    performance.now() < retryAt ||
    !ptyId ||
    reattachedPtys.has(ptyId) ||
    wslLocalPtyPresence.has(ptyId) ||
    !windowHearsPty(ptyId)
  ) {
    return
  }
  settling = true
  void settleAwaitingLaunch(bound.store)
    .then(
      (won) => {
        retryDelayMs = 0
        return (
          won &&
          bound.sendToPty(ptyId, {
            kind: 'on',
            source: 'first_launch',
            ...(agent ? { agent } : {})
          })
        )
      },
      (error: unknown) => {
        retryDelayMs = Math.min(Math.max(retryDelayMs * 2, FIRST_RETRY_MS), MAX_RETRY_MS)
        retryAt = performance.now() + retryDelayMs
        throw error
      }
    )
    .catch((error: unknown) => console.warn('[agent-hooks] CLI hooks notice failed:', error))
    .finally(() => {
      settling = false
    })
}

/** The hook server's per-event listener: set only while the profile awaits its first CLI hook. */
export function firstLocalCliHookListener(
  settings: AgentStatusHooksSettings
): ((paneKey: string, agent?: AgentHookWriteTarget) => void) | undefined {
  return isAwaitingLaunch(settings) ? noteFirstLocalCliHook : undefined
}

/** Call when a desktop Settings edit that installed or removed hooks commits; the returned step takes its result. */
export function noteAgentHookSettingsEdit(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings,
  setsMaster = false
): (statuses: readonly AgentHookInstallStatus[], send: Send) => Promise<boolean> {
  const toCli = before.agentDefaultSurface === 'chat' && after.agentDefaultSurface !== 'chat'
  const on = isAgentStatusHooksEnabled(after)
  const wasOn = isAgentStatusHooksEnabled(before)
  // Off again while already off repeats the removal, so its result counts too.
  const master = on ? setsMaster && !wasOn : setsMaster || wasOn
  // A later surface or hooks edit supersedes this one, so an older result never looks current.
  const edit =
    before.agentDefaultSurface !== after.agentDefaultSurface || master ? ++globalEdits : 0
  const claimsFirstLaunch = isAwaitingLaunch(after)
  const prior = before.agentHookAdmission
  const firstSwitch = prior?.version === 3 && prior.phase === 'settled' && prior.autoOff
  return async (statuses, send) => {
    const current = store.getSettings()
    const edited = statuses.filter(
      ({ agent, state }) =>
        state !== 'skipped' &&
        (master ||
          (nativeChatPreferenceFor(before, agent) && !nativeChatPreferenceFor(current, agent)))
    )
    if (edited.length) {
      const wanted = { enabled: on || !master, origin: master ? 'master' : 'surface' } as const
      const agents = edited.map(({ agent }) => agent)
      send({
        kind: 'settled',
        agents,
        failed: failedAgentHooks(current, edited, wanted),
        ...wanted
      })
    }
    const targeted = statuses.filter(
      (status) =>
        status.state !== 'skipped' ||
        (status.skipReason !== 'cli_not_found' && status.skipReason !== 'agent_disabled')
    )
    const stillCli = (settings: NoticeSettings): boolean =>
      edit === globalEdits &&
      settings.agentDefaultSurface !== 'chat' &&
      settings.agentStatusHooksEnabled !== false &&
      targeted.every(({ agent }) => isAgentStatusHooksEnabledForAgent(settings, agent))
    if (
      !toCli ||
      (!claimsFirstLaunch && !firstSwitch) ||
      targeted.length === 0 ||
      targeted.some((status) => status.state !== 'installed') ||
      !stillCli(store.getSettings()) ||
      // This edit kept the first-launch claim, so it shows the notice only if it settles it.
      (claimsFirstLaunch &&
        !(await settleAwaitingLaunch(store, stillCli).catch((error: unknown) => {
          console.warn('[agent-hooks] CLI hooks notice failed:', error)
          return false
        })))
    ) {
      return false
    }
    send({ kind: 'on', source: 'switched_to_terminal' })
    return true
  }
}

export function resetFirstCliLaunchHookNoticeForTesting(): void {
  desktop = undefined
  settling = false
  retryDelayMs = 0
  retryAt = 0
}
