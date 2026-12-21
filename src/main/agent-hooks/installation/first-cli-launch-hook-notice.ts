import { randomUUID } from 'node:crypto'
import {
  isAgentHookInstallFailure,
  readAgentHookAdmission,
  type LocalAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getPtyIdForPaneKey } from '../../ipc/pty/pane/key-state'
import { windowHearsPty } from '../../runtime/client/events/window-relay-guard'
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
      deriveUpdates: (current: NoticeSettings) => {
        agentHookAdmission: LocalAgentHookAdmission & { noticePending?: true }
      }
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

function pendingDelivery(settings: AgentStatusHooksSettings): boolean {
  const record = settings?.agentHookAdmission
  return (
    record?.version === 3 &&
    record.phase === 'settled' &&
    'noticePending' in record &&
    record.noticePending === true
  )
}

const isAwaitingLaunch = (settings: AgentStatusHooksSettings): boolean =>
  readAgentHookAdmission(settings)?.phase === 'awaiting_launch' || pendingDelivery(settings)

let pending: { id: string; finish: (received: boolean) => void } | undefined

export function acknowledgeFirstCliLaunch(noticeId: unknown): void {
  if (pending && pending.id === noticeId) {
    pending.finish(true)
  }
}

// The random receipt goes only to the owner, never into shared settings.
function deliver(send: Send): Promise<boolean> {
  const id = randomUUID()
  return new Promise<boolean>((resolve) => {
    const finish = (received: boolean): void => {
      clearTimeout(timer)
      pending = undefined
      resolve(received)
    }
    const timer = setTimeout(() => finish(false), 5000)
    pending = { id, finish }
    try {
      send({ kind: 'on', noticeId: id })
    } catch {
      finish(false)
    }
  })
}

async function settleAwaitingLaunch(
  store: FirstCliLaunchStore,
  send: Send,
  accept: (current: NoticeSettings) => boolean = () => true
): Promise<boolean> {
  if (settling) {
    return false
  }
  settling = true
  try {
    let won = false
    await store.updateSettingsAndFlush(
      {},
      {
        notifyListeners: true,
        shouldUpdate: (current) =>
          isAwaitingLaunch(current) && accept(current) && !isHookStartupQuitting(store),
        deriveUpdates: (current) => {
          won = true
          return {
            agentHookAdmission: {
              ...readAgentHookAdmission(current)!,
              phase: 'settled',
              noticePending: true
            }
          }
        }
      }
    )
    if (!won || !(await deliver(send))) {
      return false
    }
    // Only receipt retires the durable marker. A restart before then retries on the next local hook.
    await store.updateSettingsAndFlush(
      {},
      {
        notifyListeners: true,
        shouldUpdate: (current) => pendingDelivery(current) && !isHookStartupQuitting(store),
        deriveUpdates: (current) => ({ agentHookAdmission: readAgentHookAdmission(current)! })
      }
    )
    return true
  } finally {
    settling = false
  }
}

/** An admitted live hook from a local terminal pane; remote, WSL guest and chat panes have no local PTY here. */
function noteFirstLocalCliHook(paneKey: string): void {
  const bound = desktop
  const ptyId = getPtyIdForPaneKey(paneKey)
  if (
    !bound ||
    settling ||
    performance.now() < retryAt ||
    !ptyId ||
    wslLocalPtyPresence.has(ptyId) ||
    !windowHearsPty(ptyId)
  ) {
    return
  }
  void settleAwaitingLaunch(bound.store, (notice) => bound.sendToPty(ptyId, notice))
    .then(
      () => {
        retryDelayMs = 0
      },
      (error: unknown) => {
        retryDelayMs = Math.min(Math.max(retryDelayMs * 2, FIRST_RETRY_MS), MAX_RETRY_MS)
        retryAt = performance.now() + retryDelayMs
        throw error
      }
    )
    .catch((error: unknown) => console.warn('[agent-hooks] CLI hooks notice failed:', error))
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
  after: NoticeSettings,
  explicitlyEnabledHooks = false
): (statuses: readonly AgentHookInstallStatus[], send: Send) => Promise<boolean> {
  const toCli = before.agentDefaultSurface === 'chat' && after.agentDefaultSurface !== 'chat'
  const hooksOn =
    explicitlyEnabledHooks &&
    before.agentStatusHooksEnabled === false &&
    after.agentStatusHooksEnabled !== false
  // A later surface or hooks edit supersedes this one, so an older result never looks current.
  const edit =
    before.agentDefaultSurface !== after.agentDefaultSurface || hooksOn ? ++globalEdits : 0
  const claimsFirstLaunch = isAwaitingLaunch(after)
  return async (statuses, send) => {
    const stillOn = (
      settings: NoticeSettings,
      agents: readonly AgentHookInstallStatus[]
    ): boolean =>
      edit === globalEdits &&
      settings.agentStatusHooksEnabled !== false &&
      agents.every((status) => isAgentStatusHooksEnabledForAgent(settings, status.agent))
    // An enable that leaves nothing installed failed, as agent-hook-outcomes records it.
    const failed = statuses.filter(
      (status) => isAgentHookInstallFailure(status) || status.state === 'not_installed'
    )
    if (failed.length) {
      if (!(toCli || hooksOn) || !stillOn(store.getSettings(), failed)) {
        return false
      }
      send({ kind: 'failed', statuses: failed })
      return true
    }
    const targeted = statuses.filter(
      (status) =>
        status.state !== 'skipped' ||
        (status.skipReason !== 'cli_not_found' && status.skipReason !== 'agent_disabled')
    )
    const stillCli = (settings: NoticeSettings): boolean =>
      settings.agentDefaultSurface !== 'chat' && stillOn(settings, targeted)
    if (
      !toCli ||
      targeted.length === 0 ||
      targeted.some((status) => status.state !== 'installed') ||
      !stillCli(store.getSettings())
    ) {
      return false
    }
    if (claimsFirstLaunch) {
      return settleAwaitingLaunch(store, send, stillCli).catch((error: unknown) => {
        console.warn('[agent-hooks] CLI hooks notice failed:', error)
        return false
      })
    }
    send({ kind: 'on' })
    return true
  }
}

export function resetFirstCliLaunchHookNoticeForTesting(): void {
  pending?.finish(false)
  desktop = undefined
  settling = false
  retryDelayMs = 0
  retryAt = 0
}
