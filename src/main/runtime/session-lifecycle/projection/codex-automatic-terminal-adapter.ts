import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { nextAutomaticAccountSwitchState } from '../../../../shared/settings/host-owned-settings'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { detectCodexTerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit-detect'
import { readCodexThreadGoalStatusFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticTerminalRuntime } from './automatic-terminal-adapters'
import { readAgentPaneForeground } from './agent-pane-foreground-read'

type CodexSettings = Parameters<typeof isCodexHistorySharedAcrossAccounts>[0] &
  Parameters<typeof hostSelectionId>[1] &
  Pick<GlobalSettings, 'accountCooldowns'>
export type CodexAutomaticTerminalRuntime = Omit<AutomaticTerminalRuntime, 'store'> & {
  readonly store: () =>
    | {
        getSettings(): CodexSettings
        updateSettings?(patch: Pick<GlobalSettings, 'accountCooldowns'>): void
      }
    | undefined
  codexPaneAccount(ptyId: string): CodexPaneAccountRecord | null
  /** The home a host-account Codex launches in; null is ~/.codex, undefined unknown. */
  codexLaunchHome?(): string | null | undefined
  readLiveTerminalScreenLines?(ptyId: string): string[] | null | Promise<string[] | null>
  isCodexPaneAccountsWarm?(): boolean
  warmCodexPaneAccounts?(): Promise<void>
  sleepingAgentSessionForPane?(
    worktreeId: string,
    paneKey: string
  ): { agent?: string; providerSession?: AgentProviderSessionMetadata } | undefined
}
const GOAL_STATUS_READ_TIMEOUT_MS = 2_000
const SCREEN_LINES_READ_TIMEOUT_MS = 500

const isLocalLivePty = (pty?: RuntimePtyWorktreeRecord): pty is RuntimePtyWorktreeRecord =>
  Boolean(pty?.connected && pty.connectionId === null && !pty.isWsl && !pty.wslDistro)

function isCodexResumePausedGoalPickerVisible(lines: readonly string[] | null): boolean {
  return Boolean(lines?.some((line) => line.includes('Resume paused goal?')))
}

export function createCodexAutomaticTerminalAdapter(
  rt: CodexAutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  const codexPaneOf = (pty: RuntimePtyWorktreeRecord): AutomaticSwitchTerminalPane | null => {
    const paneKey = rt.paneOfPty(pty).paneKey
    if (!isLocalLivePty(pty) || isRemoteRuntimePtyId(pty.ptyId) || !paneKey) {
      return null
    }
    const row = rt.getAgentStatusRowsForPane(paneKey).find((c) => c.agentType === 'codex')
    if (row?.structuredHost) {
      return null
    }
    const saved = rt.sleepingAgentSessionForPane?.(pty.worktreeId, paneKey)
    const session =
      normalizeAgentProviderSession(row?.providerSession) ??
      normalizeAgentProviderSession(saved?.agent === 'codex' ? saved.providerSession : undefined) ??
      null
    if (!row && !session && pty.launchAgent !== 'codex' && pty.foregroundAgent !== 'codex') {
      return null
    }
    return { agent: 'codex', pty, paneKey, session, ...(!session && { cannotFollow: true }) }
  }
  const settings = () => rt.store()?.getSettings() ?? {}
  return {
    agents: ['codex'],
    get resumes() {
      return isCodexHistorySharedAcrossAccounts(settings())
    },
    limit: detectCodexTerminalUsageLimit,
    noteOffHostLimit: (accountId, resetAt, now) => {
      const store = rt.store()
      if (!store?.updateSettings) {
        return
      }
      const settings = store.getSettings()
      const key = hostCooldownAccountKey('codex', accountId)
      if ((settings.accountCooldowns?.codex?.[key] ?? 0) >= resetAt) {
        return
      }
      const { accountCooldowns } = nextAutomaticAccountSwitchState(
        settings,
        'codex',
        key,
        resetAt,
        [],
        now
      )
      store.updateSettings({ accountCooldowns })
    },
    hostAccount: () => hostSelectionId('codex', settings()),
    get paneForKey() {
      return rt.isCodexPaneAccountsWarm && !rt.isCodexPaneAccountsWarm()
        ? undefined
        : (paneKey: string) => {
            const pty = rt.getPtyRecordForPaneKey?.(paneKey)
            return pty ? codexPaneOf(pty) : null
          }
    },
    panes: async () => {
      await rt.warmCodexPaneAccounts?.()
      return rt.snapshotAgyHostPtys().flatMap((pty) => codexPaneOf(pty) ?? [])
    },
    continueBeforePaste: async (pane, ptyId) => {
      const threadId = pane.session?.id
      if (!threadId) {
        return undefined
      }
      const rawHome = rt.codexLaunchHome?.()
      if (rawHome === undefined) {
        return undefined
      }
      const status = await withTimeout(
        readCodexThreadGoalStatusFromWorker(
          rawHome ?? getSystemCodexHomePath(),
          process.env.CODEX_SQLITE_HOME ?? null,
          threadId
        ),
        GOAL_STATUS_READ_TIMEOUT_MS,
        null
      )
      if (status !== 'paused' && status !== 'blocked') {
        return undefined
      }
      const lines = await withTimeout(
        Promise.resolve(rt.readLiveTerminalScreenLines?.(ptyId) ?? null).catch(() => null),
        SCREEN_LINES_READ_TIMEOUT_MS,
        null
      )
      return isCodexResumePausedGoalPickerVisible(lines) ? '\x1b' : undefined
    },
    paneAccount: (pane) => {
      const record = rt.codexPaneAccount(pane.pty.ptyId)
      return record?.selectionKey === 'host' ? record.accountId : undefined
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const current = pty?.connected ? codexPaneOf(pty) : null
      return (
        Boolean(current && pane.session && current.session?.id === pane.session.id) &&
        (await readAgentPaneForeground(rt.ptyController(), pane.pty.ptyId, 'codex')) === true
      )
    }
  }
}
