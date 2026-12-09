import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { codexUsageLimitResetFromText } from '../../../codex/structured/catalog/codex-usage-limits'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticTerminalRuntime } from './automatic-terminal-adapters'
import { readAgentPaneForeground } from './agent-pane-foreground-read'

type PaneRecord = { pty: RuntimePtyWorktreeRecord; session: AgentProviderSessionMetadata | null }

type CodexSettingsSlice = Partial<
  Pick<
    GlobalSettings,
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'codexShareHistoryAcrossAccounts'
  >
>

export type CodexAutomaticTerminalRuntime = Pick<
  AutomaticTerminalRuntime,
  | 'ptysById'
  | 'ptyController'
  | 'getPtyRecordForPaneKey'
  | 'paneOfPty'
  | 'snapshotAgyHostPtys'
  | 'getAgentStatusRowsForPane'
> & {
  readonly store: () => { getSettings(): CodexSettingsSlice } | undefined
  codexPaneAccount(ptyId: string): CodexPaneAccountRecord | null
  isCodexPaneAccountsWarm?(): boolean
  warmCodexPaneAccounts?(): Promise<void>
  sleepingAgentSessionForPane?(
    worktreeId: string,
    paneKey: string
  ): { agent?: string; providerSession?: AgentProviderSessionMetadata } | undefined
}

const isLocalLivePty = (pty?: RuntimePtyWorktreeRecord): pty is RuntimePtyWorktreeRecord =>
  Boolean(pty?.connected && pty.connectionId === null && !pty.isWsl && !pty.wslDistro)

export function createCodexAutomaticTerminalAdapter(
  rt: CodexAutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  const codexPaneOf = (pty: RuntimePtyWorktreeRecord): PaneRecord | null => {
    const recorded = rt.paneOfPty(pty).paneKey
    if (!isLocalLivePty(pty) || isRemoteRuntimePtyId(pty.ptyId) || !recorded) {
      return null
    }
    const row = rt.getAgentStatusRowsForPane(recorded).find((c) => c.agentType === 'codex')
    if (row?.structuredHost) {
      return null
    }
    const saved = rt.sleepingAgentSessionForPane?.(pty.worktreeId, recorded)
    const session =
      normalizeAgentProviderSession(row?.providerSession) ??
      normalizeAgentProviderSession(saved?.agent === 'codex' ? saved.providerSession : undefined)
    return !row && !session && pty.launchAgent !== 'codex' && pty.foregroundAgent !== 'codex'
      ? null
      : { pty, session: session ?? null }
  }
  const toCodexPane = (pane: PaneRecord, paneKey: string): AutomaticSwitchTerminalPane => ({
    agent: 'codex',
    ...pane,
    paneKey,
    ...(!pane.session && { cannotFollow: true })
  })
  const lookupPaneForKey = (paneKey: string) => {
    const pty = rt.getPtyRecordForPaneKey?.(paneKey)
    const pane = pty ? codexPaneOf(pty) : null
    return pane ? toCodexPane(pane, paneKey) : null
  }
  return {
    agents: ['codex'],
    get resumes() {
      return isCodexHistorySharedAcrossAccounts(rt.store()?.getSettings() ?? {})
    },
    limit: (row, now) => {
      const failure = row.mainAgent?.failure
      if (failure?.error !== 'usage_limit_exceeded') {
        return null
      }
      const resetsAt =
        usageLimitResetsAt(failure.resetsAt, now) ??
        codexUsageLimitResetFromText(failure.message ?? '', row.mainAgent?.stateStartedAt ?? now)
      return resetsAt !== undefined ? { resetsAt } : {}
    },
    hostAccount: () => hostSelectionId('codex', rt.store()?.getSettings() ?? {}),
    get paneForKey() {
      return rt.isCodexPaneAccountsWarm && !rt.isCodexPaneAccountsWarm()
        ? undefined
        : lookupPaneForKey
    },
    panes: async () => {
      await rt.warmCodexPaneAccounts?.()
      return rt.snapshotAgyHostPtys().flatMap((pty) => {
        const pane = codexPaneOf(pty)
        const paneKey = pane ? rt.paneOfPty(pty).paneKey : null
        return pane && paneKey ? [toCodexPane(pane, paneKey)] : []
      })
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
