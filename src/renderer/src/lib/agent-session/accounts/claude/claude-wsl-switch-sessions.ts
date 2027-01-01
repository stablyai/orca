/** Running Claude terminals of one WSL distro that a pick for that distro leaves on another account. */
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getRendererAppPlatform } from '../../../../app-shell/platform/renderer-app-platform'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import {
  isClaudePaneOnAccount,
  resolveClaudePaneFolder
} from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { resolveAgentAccountRestartResumeStartup } from '../agent-account-restart-startup'
import {
  getCodexAccountSwitchLaneMatcher,
  isForeignMachineCodexPtyId,
  resolveCodexPaneSelectionLane
} from '../codex-pane-selection-lane'
import { isSessionHeldByAnotherPane } from '../../identity/claude-session-pane-holders'

type Session = { ptyId: string; worktreeId: string; tabId: string; leafId: string }
type Pane = Session & {
  paneKey: string
  shellOverride: string | undefined
  sessionId: string | undefined
  transcriptPath: string | undefined
}
type Switch = {
  target: CodexAccountSelectionTarget
  /** Null is System default. */
  fromAccountId: string | null
  toAccountId: string | null
}
export type ClaudeWslSwitchSessions = {
  /** On the account being left, and able to resume on the picked one. */
  move: Session[]
  /** May still be on the account being left, but no restart from here can move them. */
  behind: number
  /** Which terminals still run Claude could not be told. */
  unchecked: number
  /** On an account this pick didn't leave. */
  elsewhere: number
}

const isClaude = (agent: string | null | undefined) =>
  agent === 'claude' || agent === 'claude-agent-teams'

function* claudePanes(state: AppState, target: CodexAccountSelectionTarget): Generator<Pane> {
  const inDistro = getCodexAccountSwitchLaneMatcher({ owner: { kind: 'local' }, target })
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      const bound = new Set(state.ptyIdsByTabId[tab.id] ?? [])
      const layout = state.terminalLayoutsByTabId[tab.id]
      const leaves = Object.entries(layout?.ptyIdsByLeafId ?? {})
      const launchAgent = leaves.length === 1 ? tab.launchAgent : undefined
      for (const [leafId, ptyId] of leaves) {
        if (
          !ptyId ||
          !isTerminalLeafId(leafId) ||
          !bound.has(ptyId) ||
          isForeignMachineCodexPtyId(ptyId) ||
          !inDistro(resolveCodexPaneSelectionLane({ state, tab, ptyId }).laneKey)
        ) {
          continue
        }
        const paneKey = makePaneKey(tab.id, leafId)
        const entry = state.agentStatusByPaneKey.get(paneKey)
        if (
          entry &&
          (entry.agentType !== 'claude' ||
            entry.structuredHostOwned ||
            entry.executionHost === 'shared')
        ) {
          continue
        }
        // A dismissed row leaves the saved session the restart itself resumes.
        const record = state.sleepingAgentSessionsByPaneKey[paneKey]
        const saved = record?.agent === 'claude' ? record.providerSession : undefined
        const foreground = state.paneForegroundAgentByPaneKey[paneKey]
        const seen =
          !foreground?.shellForeground && (isClaude(foreground?.agent) || isClaude(launchAgent))
        if (!entry && !saved && !seen) {
          continue
        }
        const session =
          normalizeAgentProviderSession(entry?.providerSession) ??
          normalizeAgentProviderSession(saved)
        yield {
          ptyId,
          worktreeId,
          tabId: tab.id,
          leafId,
          paneKey,
          shellOverride: tab.shellOverride,
          sessionId: session?.id,
          transcriptPath: session?.transcriptPath
        }
      }
    }
  }
}

/** Windows cannot see processes inside WSL, so the distro's hooks and shell marks decide. */
function isRunning(state: AppState, paneKey: string): boolean | 'unchecked' {
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  if (foreground?.shellForeground) {
    return false
  }
  const live = state.agentStatusByPaneKey.get(paneKey)
  const seen =
    (live?.agentType === 'claude' && live.restoredUnconfirmed !== true) ||
    (foreground?.agentEvidence === 'process-read' && isClaude(foreground.agent))
  return seen || 'unchecked'
}

const folderOf = (state: AppState, pane: Pane) =>
  resolveClaudePaneFolder(
    pane.transcriptPath,
    state.settings?.claudeManagedAccounts ?? [],
    undefined,
    getRendererAppPlatform()
  )

export function findClaudeWslSwitchSessions(args: Switch): ClaudeWslSwitchSessions {
  const state = useAppStore.getState()
  const found: ClaudeWslSwitchSessions = { move: [], behind: 0, unchecked: 0, elsewhere: 0 }
  for (const pane of claudePanes(state, args.target)) {
    const folder = pane.sessionId ? folderOf(state, pane) : undefined
    const running = isRunning(state, pane.paneKey)
    if (!running || (folder && isClaudePaneOnAccount(folder, args.toAccountId))) {
      continue
    }
    const leaving = !folder || isClaudePaneOnAccount(folder, args.fromAccountId)
    const { ptyId, worktreeId, tabId, leafId, shellOverride } = pane
    if (running === 'unchecked') {
      found.unchecked += Number(leaving)
    } else if (!leaving) {
      found.elsewhere += 1
    } else if (
      !folder ||
      !pane.sessionId ||
      isSessionHeldByAnotherPane(state, pane.paneKey, pane.sessionId) ||
      !resolveAgentAccountRestartResumeStartup('claude', {
        tabId,
        leafId,
        worktreeId,
        shellOverride
      })
    ) {
      found.behind += 1
    } else {
      found.move.push({ ptyId, worktreeId, tabId, leafId })
    }
  }
  return found
}

/** Restarts an earlier pick queued for terminals that already run on the account now picked. */
export function queuedClaudeWslRestartsOnAccount(
  target: CodexAccountSelectionTarget,
  accountId: string | null
): string[] {
  const state = useAppStore.getState()
  return [...claudePanes(state, target)].flatMap((pane) =>
    state.pendingPaneAccountRestarts[pane.ptyId] === 'claude' &&
    isClaudePaneOnAccount(folderOf(state, pane), accountId)
      ? [pane.ptyId]
      : []
  )
}
