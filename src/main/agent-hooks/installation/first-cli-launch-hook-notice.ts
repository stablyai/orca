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
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { retainSharedGrokHookOwner } from '../../grok/grok-hook-owners'
import { getPtyIdForPaneKey, reattachedPtys } from '../../pty/pane/key-state'
import { windowHearsPty } from '../../runtime/client/events/window-relay-guard'
import { wslLocalPtyPresence } from '../wsl-relay/wsl-local-pty-presence'
import { isHookStartupQuitting } from './agent-hook-birth-proof'

type NoticeSettings = NonNullable<AgentStatusHooksSettings>

export type FirstCliLaunchStore = {
  getSettings: () => NoticeSettings
  updateSettingsAndFlush: (
    updates: Record<string, never>,
    options: {
      notifyListeners: true
      shouldUpdate: (current: NoticeSettings) => boolean
      deriveUpdates: (current: NoticeSettings) => {
        agentHookAdmission: AgentHookAdmission
        agentStatusHooksEnabled?: boolean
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
const settling = new Set<AgentHookWriteTarget>()
// A rejected save waits before the next hook may retry it, so a failing disk is not hit per event.
const FIRST_RETRY_MS = 1000
const MAX_RETRY_MS = 5 * 60_000
let retryDelayMs = 0
let retryAt = 0

/** Only the desktop app binds its profile and windows; serve mode and headless hosts never show the notice. */
export function bindFirstCliLaunch(deps: NonNullable<typeof desktop>): void {
  desktop = deps
}

// Chat onboarding is an automatic hold. An explicit off never opens on launch.
export function canLiftChatHookHold(settings: AgentStatusHooksSettings, agent: TuiAgent): boolean {
  const admission = settings?.agentHookAdmission
  return (
    admission?.version === 3 &&
    admission.phase !== 'waiting' &&
    admission.autoOff === true &&
    isAgentStatusHooksEnabledForAgent({ ...settings, agentStatusHooksEnabled: true }, agent)
  )
}

export async function prepareLocalHookChoice(agent: TuiAgent): Promise<void> {
  const store = desktop?.store
  if (!store || !canLiftChatHookHold(store.getSettings(), agent)) {
    return
  }
  await store
    .updateSettingsAndFlush(
      {},
      {
        notifyListeners: true,
        shouldUpdate: (current) =>
          canLiftChatHookHold(current, agent) && !isHookStartupQuitting(store),
        deriveUpdates: (current) => ({
          agentStatusHooksEnabled: true,
          agentHookAdmission: { ...readAgentHookAdmission(current)!, phase: 'awaiting_launch' }
        })
      }
    )
    .catch((error: unknown) => console.warn('[agent-hooks] could not save terminal choice:', error))
}

function awaitingAgent(settings: NoticeSettings, agent: AgentHookWriteTarget): boolean {
  return (
    !readAgentHookAdmission(settings)?.notifiedHookIds?.includes(agent) &&
    isAgentStatusHooksEnabledForAgent(settings, agent)
  )
}

async function claimNotice(
  store: FirstCliLaunchStore,
  agent: AgentHookWriteTarget
): Promise<boolean> {
  let won = false
  await store.updateSettingsAndFlush(
    {},
    {
      notifyListeners: true,
      shouldUpdate: (current) => awaitingAgent(current, agent) && !isHookStartupQuitting(store),
      deriveUpdates: (current) => {
        const record = readAgentHookAdmission(current)
        won = true
        return {
          agentHookAdmission: {
            ...(record ?? ({ version: 3, origin: 'notice' } as const)),
            phase: 'settled',
            notifiedHookIds: [...(record?.notifiedHookIds ?? []), agent]
          }
        }
      }
    }
  )
  return won
}

/** An admitted live hook from a local terminal pane; remote, WSL guest and chat panes have no local PTY here. */
function noteFirstLocalCliHook(paneKey: string, agent?: AgentHookWriteTarget): void {
  const bound = desktop
  if (!bound || !agent || settling.has(agent) || !awaitingAgent(bound.store.getSettings(), agent)) {
    return
  }
  const ptyId = getPtyIdForPaneKey(paneKey)
  if (
    performance.now() < retryAt ||
    !ptyId ||
    reattachedPtys.has(ptyId) ||
    wslLocalPtyPresence.has(ptyId) ||
    !windowHearsPty(ptyId)
  ) {
    return
  }
  settling.add(agent)
  void claimNotice(bound.store, agent)
    .then(
      (won) => {
        retryDelayMs = 0
        return (
          won &&
          bound.sendToPty(ptyId, {
            kind: 'on',
            source: 'first_launch',
            agent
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
      settling.delete(agent)
    })
}

export function firstLocalCliHookListener(
  settings: AgentStatusHooksSettings
): ((paneKey: string, agent?: AgentHookWriteTarget) => void) | undefined {
  if (!isAgentStatusHooksEnabled(settings)) {
    return undefined
  }
  const notified = readAgentHookAdmission(settings)?.notifiedHookIds
  const shareGrok =
    process.platform === 'win32' && isAgentStatusHooksEnabledForAgent(settings, 'grok')
  return (paneKey, agent) => {
    if (shareGrok && agent === 'grok' && desktop) {
      const pty = getPtyIdForPaneKey(paneKey)
      if (pty && !wslLocalPtyPresence.has(pty) && !isHookStartupQuitting(desktop.store)) {
        retainSharedGrokHookOwner()
      }
    }
    if (agent && !notified?.includes(agent)) {
      noteFirstLocalCliHook(paneKey, agent)
    }
  }
}

export function noteAgentHookSettingsEdit(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings
): (statuses: readonly AgentHookInstallStatus[], send: Send) => void {
  const masterOff = isAgentStatusHooksEnabled(before) && !isAgentStatusHooksEnabled(after)
  return (statuses, send) => {
    if (!masterOff || !statuses.length) {
      return
    }
    const wanted = { enabled: false, origin: 'master' } as const
    send({
      kind: 'settled',
      agents: statuses.map(({ agent }) => agent),
      failed: failedAgentHooks(store.getSettings(), statuses, wanted),
      ...wanted
    })
  }
}
