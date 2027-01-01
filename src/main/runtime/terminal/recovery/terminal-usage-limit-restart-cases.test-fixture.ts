import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'

export const coldCases = [
  ['no file', 'ordinary'],
  ['cold empty', 'ordinary'],
  ['locked file', 'ordinary'],
  ['cold assigned', 'continued', 'reattach'],
  ['opens empty', 'ordinary'],
  ['opens assigned', 'continued'],
  ['opens during stop', 'continued'],
  ['opens after stop', 'continued'],
  ['opens at spawn', 'continued']
] as const

export const restartCases = [
  ...coldCases,
  ['moved tab', 'continued'],
  ['opening worker', 'continued'],
  ['drag during stop', 'continued'],
  ['opening terminal', 'ordinary'],
  ['opening past deadline', 'untouched'],
  ['query fails', 'ordinary'],
  ['query fails after capture', 'untouched'],
  ['stop', 'untouched'],
  ['missing session', 'untouched'],
  ['reassignment', 'untouched'],
  ['failed create', 'failed'],
  ['success', 'continued'],
  ['new input', 'held'],
  ['codex', 'continued'],
  ['codex input before retry', 'continued'],
  ['deadline before stop', 'untouched'],
  ['deadline during stop', 'continued'],
  ['deadline after stop', 'continued'],
  ['deadline during spawn', 'continued'],
  ['deadline awaiting bind', 'continued'],
  ['failed stop after exit', 'failed'],
  ['settled during switch', 'untouched'],
  ['reassigned while warming', 'untouched'],
  ['settled', 'untouched', 'hidden'],
  ['reassigned', 'untouched', 'hidden'],
  ['success', 'continued', 'live'],
  ['codex', 'continued', 'live'],
  ['unassigned', 'ordinary', 'live'],
  ['settled', 'untouched', 'live changed'],
  ['reassigned', 'untouched', 'live changed'],
  ['settled', 'untouched', 'reattach'],
  ['reassigned', 'untouched', 'reattach'],
  ['settled', 'untouched', 'late'],
  ['reassigned', 'untouched', 'late'],
  ['reused id', 'failed'],
  ['account changed during spawn', 'failed']
] as const

export type PaneRestartOptions = {
  provider: 'claude' | 'codex' | 'antigravity'
  order?: readonly string[]
  host?: string | null
  paneCount?: number
  accounts?: readonly string[]
  models?: readonly string[]
  resets?: readonly number[]
  noReset?: boolean
  room?: boolean
  spent?: readonly string[]
  extraCd?: Record<string, number>
  launchEnv?: NodeJS.ProcessEnv
  resumes?: boolean
  cannotFollow?: boolean
  afterStop?: () => void
  onSelect?: () => Promise<void> | void
  onSwitchStart?: () => Promise<void> | void
  onMoveCheck?: () => Promise<void> | void
  delivery?: ReturnType<typeof delayedDelivery>
}

export function delayedDelivery() {
  return { started: Promise.withResolvers<void>(), accepted: Promise.withResolvers<boolean>() }
}

export function paneRestartMover(
  isEnabled: (provider: string) => boolean,
  panes: AutomaticSwitchTerminalPane[],
  rows: Map<string, AgentStatusIpcPayload>,
  delivery?: ReturnType<typeof delayedDelivery>,
  afterStop?: () => void
) {
  return new AutomaticPaneMover({
    isSwitchingEnabled: isEnabled,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, session, stillCurrent, beforeStop) => {
      const i = panes.findIndex((p) => p.pty.ptyId === ptyId)
      if (!(await stillCurrent()) || !beforeStop(panes[i]!.pty)) {
        return { ok: false, reason: 'busy' }
      }
      afterStop?.()
      const nextId = `${ptyId}-next`
      panes[i] = { ...panes[i]!, pty: { ...panes[i]!.pty, ptyId: nextId } }
      const followupAccepted = Promise.resolve().then(async () => {
        try {
          session.assertBeforeFollowup?.()
        } catch {
          return false
        }
        await session.followupBeforePaste?.(nextId)
        const row = rows.get(panes[i]!.paneKey)!
        row.stateStartedAt++
        delivery?.started.resolve()
        return delivery?.accepted.promise ?? true
      })
      return { ok: true, ptyId: nextId, followupAccepted }
    }
  })
}

export const activePatch = (p: 'claude' | 'codex', id: string): Partial<GlobalSettings> =>
  p === 'claude'
    ? {
        activeClaudeManagedAccountId: id,
        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
    : {
        activeCodexManagedAccountId: id,
        activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
