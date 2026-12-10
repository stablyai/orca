import { createReadStream, watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import { record } from '../../../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { isCodexParentStatusTranscriptLine } from '../../../../shared/agent-hook-listener/providers/codex/codex-status-transcript-line'
import { codexRolloutEndsAtLimitCut } from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { codexUsageLimitResetFromText } from '../../../codex/structured/catalog/codex-usage-limits'
import { codexHomeUsesSharedStore } from '../../../codex/history/shared-store/codex-account-sqlite-home-config'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticTerminalRuntime } from './automatic-terminal-adapters'
import { readAgentPaneForeground } from './agent-pane-foreground-read'

type CodexSettings = Parameters<typeof isCodexHistorySharedAcrossAccounts>[0] &
  Parameters<typeof hostSelectionId>[1]
export type CodexAutomaticTerminalRuntime = Omit<AutomaticTerminalRuntime, 'store'> & {
  readonly store: () => { getSettings(): CodexSettings } | undefined
  codexPaneAccount(ptyId: string): CodexPaneAccountRecord | null
  /** The home a host-account Codex launches in; null is ~/.codex, undefined unknown. */
  codexLaunchHome?(): string | null | undefined
  isCodexPaneAccountsWarm?(): boolean
  warmCodexPaneAccounts?(): Promise<void>
  sleepingAgentSessionForPane?(
    worktreeId: string,
    paneKey: string
  ): { agent?: string; providerSession?: AgentProviderSessionMetadata } | undefined
}
const GOAL_READ_TIMEOUT_MS = 5_000
const ROLLOUT_TAIL_BYTES = 256 * 1024
const ROLLOUT_WATCH_MS = 120_000

type RolloutGuard = { changed: boolean; close: () => void }

/** Flags any rollout write (a /goal pause or a prompt typed meanwhile) from the goal check until the
 *  stop, whose last check runs synchronously. A watch that outlives the move counts as changed. */
function guardRollout(path: string): RolloutGuard {
  const guard: RolloutGuard = { changed: false, close: () => {} }
  const watcher = watch(path)
  const timer = setTimeout(() => changed(), ROLLOUT_WATCH_MS)
  timer.unref?.()
  const changed = () => {
    guard.changed = true
    guard.close()
  }
  guard.close = () => {
    clearTimeout(timer)
    watcher.close()
  }
  watcher.on('change', changed).on('rename', changed).on('error', changed)
  return guard
}

/** The row's goal flag is from the cut's end; a /goal pause or clear typed since leaves it stale. */
async function rolloutStillAtLimitCut(path: string, signal: AbortSignal): Promise<boolean> {
  const { size } = await stat(path)
  if (size === 0) {
    return false
  }
  const start = Math.max(0, size - ROLLOUT_TAIL_BYTES)
  const chunks: Buffer[] = []
  // A timed-out read is aborted, so a stalled disk keeps no handle open.
  for await (const chunk of createReadStream(path, { start, end: size - 1, signal })) {
    chunks.push(Buffer.from(chunk))
  }
  const lines = Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .slice(start > 0 ? 1 : 0)
  return codexRolloutEndsAtLimitCut(
    lines.filter(isCodexParentStatusTranscriptLine).flatMap((line) => {
      try {
        return [record(JSON.parse(line)) ?? {}]
      } catch {
        return []
      }
    })
  )
}

const isLocalLivePty = (pty?: RuntimePtyWorktreeRecord): pty is RuntimePtyWorktreeRecord =>
  Boolean(pty?.connected && pty.connectionId === null && !pty.isWsl && !pty.wslDistro)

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
  // Resolving the home reads the filesystem synchronously, so panes moving to one account share it;
  // its config is read again each time, since the history pass may link it after the first move.
  let launchHome: { key: string; home: string | null | undefined } | undefined
  // Panes told to type `/goal resume`, so a pause typed while the move prepares stops the move.
  const resuming = new WeakMap<AutomaticSwitchTerminalPane, RolloutGuard>()
  const targetHome = (): string | null | undefined => {
    const key = `${hostSelectionId('codex', settings())}\0${isCodexHistorySharedAcrossAccounts(settings())}`
    if (launchHome?.key !== key) {
      launchHome = { key, home: rt.codexLaunchHome?.() }
    }
    return launchHome.home
  }
  return {
    agents: ['codex'],
    get resumes() {
      return isCodexHistorySharedAcrossAccounts(settings())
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
    continuePrompt: (pane) => {
      const row = rt.getAgentStatusRowsForPane(pane.paneKey).find((c) => c.agentType === 'codex')
      const rollout = pane.session?.transcriptPath
      if (!row?.mainAgent?.failure?.goalStopped || !rollout) {
        return Promise.resolve(undefined)
      }
      // Another home's goal store has no such goal, and Codex would answer that none exists.
      const signal = AbortSignal.timeout(GOAL_READ_TIMEOUT_MS)
      const prompt = (async () => {
        const home = targetHome()
        if (home === undefined) {
          return undefined
        }
        const guard = guardRollout(rollout)
        if (
          !(await rolloutStillAtLimitCut(rollout, signal)) ||
          !(await codexHomeUsesSharedStore(home, signal)) ||
          guard.changed
        ) {
          guard.close()
          return undefined
        }
        resuming.get(pane)?.close()
        resuming.set(pane, guard)
        return '/goal resume'
      })()
      return withTimeout(prompt, GOAL_READ_TIMEOUT_MS, undefined)
    },
    paneAccount: (pane) => {
      const record = rt.codexPaneAccount(pane.pty.ptyId)
      return record?.selectionKey === 'host' ? record.accountId : undefined
    },
    paneStillMovesNow: (pane) => resuming.get(pane)?.changed !== true,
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
