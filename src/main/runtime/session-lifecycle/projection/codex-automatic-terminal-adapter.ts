import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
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
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { readAgentPaneForeground } from './agent-pane-foreground-read'

type PaneRecord = { pty: RuntimePtyWorktreeRecord; session: AgentProviderSessionMetadata | null }

export type CodexAutomaticTerminalRuntime = {
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly ptyController: () => RuntimePtyController | null
  readonly store: () =>
    | {
        getSettings(): Partial<
          Pick<
            GlobalSettings,
            | 'activeCodexManagedAccountId'
            | 'activeCodexManagedAccountIdsByRuntime'
            | 'codexShareHistoryAcrossAccounts'
          >
        >
      }
    | undefined
  getPtyRecordForPaneKey?(paneKey: string): RuntimePtyWorktreeRecord | undefined
  paneOfPty(pty: RuntimePtyWorktreeRecord | undefined): { paneKey: string | null }
  codexPaneAccount(ptyId: string): CodexPaneAccountRecord | null
  sleepingAgentSessionForPane?(
    worktreeId: string,
    paneKey: string
  ): { agent?: string; providerSession?: AgentProviderSessionMetadata } | undefined
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
}

const isLocalLivePty = (
  pty: RuntimePtyWorktreeRecord | undefined
): pty is RuntimePtyWorktreeRecord =>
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
    if (!row && !session && pty.launchAgent !== 'codex' && pty.foregroundAgent !== 'codex') {
      return null
    }
    return { pty, session: session ?? null }
  }
  const toCodexPane = (pane: PaneRecord, paneKey: string): AutomaticSwitchTerminalPane => ({
    agent: 'codex',
    pty: pane.pty,
    paneKey,
    session: pane.session,
    ...(!pane.session ? { cannotFollow: true } : {})
  })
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
      const at = row.mainAgent?.stateStartedAt ?? now
      const resetsAt =
        usageLimitResetsAt(failure.resetsAt, now) ??
        codexUsageLimitResetFromText(failure.message ?? '', at)
      return resetsAt !== undefined ? { resetsAt } : {}
    },
    hostAccount: () => hostSelectionId('codex', rt.store()?.getSettings() ?? {}),
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      const pane = pty ? codexPaneOf(pty) : null
      return pane ? toCodexPane(pane, paneKey) : null
    },
    panes: async () => {
      const panes: AutomaticSwitchTerminalPane[] = []
      for (const pty of rt.ptysById.values()) {
        const pane = codexPaneOf(pty)
        const paneKey = pane ? rt.paneOfPty(pty).paneKey : null
        if (pane && paneKey) {
          panes.push(toCodexPane(pane, paneKey))
        }
      }
      return panes
    },
    paneAccount: (pane) => {
      const record = rt.codexPaneAccount(pane.pty.ptyId)
      return record?.selectionKey === 'host' ? record.accountId : undefined
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const current = pty?.connected ? codexPaneOf(pty) : null
      if (!current || !pane.session || current.session?.id !== pane.session.id) {
        return false
      }
      return (await readAgentPaneForeground(rt.ptyController(), pane.pty.ptyId, 'codex')) === true
    }
  }
}
