import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  collectLeafPtyIds,
  collectTabPtyIds
} from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { guardRunningTerminalClose } from '@/components/terminal/tab-lifecycle/running-terminal-close-guard'
import { closeTerminalSplitPane } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import {
  captureTerminalSurfaceIdentity,
  isRetainedTerminalSurfaceIdentity
} from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { CliChatResumeSource } from './cli-chat-resume-source'

export type CliChatResumeCloseHooks = {
  /** The host answered for every pane; what follows waits on the user or on the exits. */
  prepared: () => void
  closing: () => void
  /** Final close scope once decided: true if only a split leaf closed, false if the whole tab closed. */
  onCloseScope?: (split: boolean) => void
  /** The user agreed to close, but the terminal changed first, so it stays open; the run
   *  decides whether it, or a newer continuation of the tab, answers. */
  refused: () => void
}

/** The panes the close takes, as the host names them. */
export function cliChatResumeClosingPaneKeys(
  state: AppState,
  source: CliChatResumeSource
): string[] {
  return closingLeaves(state, source).map((leaf) => toHostSessionPaneKey(`${source.tabId}:${leaf}`))
}

/** Continuing from a split closes only its own pane. */
function isCliChatResumeSplit(state: AppState, source: CliChatResumeSource): boolean {
  const root = state.terminalLayoutsByTabId[source.tabId]?.root
  return !!root && collectLayoutLeafIdsInOrder(root).length > 1
}

function closingPtyIds(state: AppState, source: CliChatResumeSource): string[] {
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  return isCliChatResumeSplit(state, source)
    ? collectLeafPtyIds(state, source.tabId, leafId)
    : collectTabPtyIds(state, source.tabId)
}

function closingLeaves(state: AppState, source: CliChatResumeSource): string[] {
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  return isCliChatResumeSplit(state, source)
    ? [leafId]
    : [...new Set([leafId, ...Object.keys(bindings).filter((leaf) => bindings[leaf])])]
}

export async function closeCliChatResumeTerminal(
  source: CliChatResumeSource,
  isCurrent: () => boolean,
  hooks: CliChatResumeCloseHooks,
  signal: AbortSignal,
  /** False when the pane runs a job other than the agent, so the running-process prompt asks. */
  consents = true
): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(source.executionHostId)
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const state = useAppStore.getState()
  const sourcePtyIds = collectLeafPtyIds(state, source.tabId, leafId)
  const ptyIds = closingPtyIds(state, source)
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  const leaves = closingLeaves(state, source)
  const originals = leaves.map((leaf) =>
    captureTerminalSurfaceIdentity(state, source.workspaceId, source.tabId, leaf)
  )
  if (
    !target ||
    originals.some((original) => !original) ||
    ptyIds.some((id) => !Object.values(bindings).includes(id))
  ) {
    throw new Error('terminal unavailable')
  }
  const terminals = await Promise.all(
    leaves.map(async (leaf) => {
      const { terminal } = await callRuntimeRpc(
        target,
        'terminal.resolvePane',
        {
          paneKey: toHostSessionPaneKey(`${source.tabId}:${leaf}`),
          worktreeId: source.workspaceId
        },
        { signal }
      )
      const original = originals.find((entry) => entry?.leafId === leaf)
      if (
        !terminal.ptyId ||
        !terminal.incarnationId ||
        !isCurrent() ||
        (original?.incarnationId && original.incarnationId !== terminal.incarnationId)
      ) {
        throw new Error('terminal unavailable')
      }
      return terminal
    })
  )
  hooks.prepared()
  return await new Promise<boolean>((resolve) => {
    let started = false
    const cancel = () => {
      if (started) {
        return
      }
      signal.removeEventListener('abort', cancel)
      resolve(false)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const validateScope = (current: AppState): { ok: boolean; split: boolean } => {
      const splitNow = isCliChatResumeSplit(current, source)
      const expectedPtyIds = splitNow ? sourcePtyIds : ptyIds
      const expectedLeaves = splitNow ? [leafId] : leaves
      const currentPtyIds = closingPtyIds(current, source)
      const currentLeaves = closingLeaves(current, source)
      const ok =
        !started &&
        !signal.aborted &&
        isCurrent() &&
        currentPtyIds.length === expectedPtyIds.length &&
        currentPtyIds.every((id) => expectedPtyIds.includes(id)) &&
        currentLeaves.length === expectedLeaves.length &&
        currentLeaves.every((leaf) => expectedLeaves.includes(leaf)) &&
        expectedLeaves.every((leaf) => {
          const original = originals.find((entry) => entry?.leafId === leaf)
          if (!original) {
            return false
          }
          const next = captureTerminalSurfaceIdentity(
            current,
            source.workspaceId,
            source.tabId,
            original.leafId
          )
          return !!next && isRetainedTerminalSurfaceIdentity(original, next)
        })
      return { ok, split: splitNow }
    }
    const startClose = (splitNow: boolean): void => {
      started = true
      signal.removeEventListener('abort', cancel)
      const closingTerminals = splitNow
        ? terminals.filter((_, index) => leaves[index] === leafId)
        : terminals
      // Skip the already-checked compatibility await so every handle's wait is sent before close.
      // Any settled wait proceeds: the create's own writer check refuses a terminal still holding it.
      const exited = Promise.allSettled(
        closingTerminals.map((terminal) =>
          callRuntimeRpc(
            target,
            'terminal.wait',
            {
              terminal: terminal.handle,
              for: 'exit',
              // Outlasts the host's explicit-close stop, so a slow stop isn't read as running.
              timeoutMs: 30_000
            },
            { signal, timeoutMs: 31_000, skipCompatibilityCheck: true }
          )
        )
      )
      hooks.onCloseScope?.(splitNow)
      hooks.closing()
      void exited.then(() => resolve(!signal.aborted))
    }
    const { paneKey, workspaceId: worktreeId, tabId } = source
    const beforeClose = (): boolean => {
      const { ok, split: splitNow } = validateScope(useAppStore.getState())
      if (!ok) {
        if (!started) {
          hooks.refused()
        }
        return false
      }
      startClose(splitNow)
      if (splitNow) {
        closeTerminalSplitPane({ paneKey, worktreeId, tabId, leafId })
        return false
      }
      return true
    }
    const closePane = (): void => {
      const { ok, split: splitNow } = validateScope(useAppStore.getState())
      if (!ok) {
        if (!started) {
          hooks.refused()
        }
        cancel()
        return
      }
      if (!splitNow) {
        // The sibling closed while this pane asked; route through tab close so pin confirmation still runs.
        closeTerminalTab(source.tabId, {
          reason: 'user',
          skipRunningProcessConfirm: true,
          preserveWorktreeSelection: true,
          onCancel: cancel,
          beforeClose
        })
        return
      }
      startClose(splitNow)
      closeTerminalSplitPane({ paneKey, worktreeId, tabId, leafId })
    }
    if (!isCliChatResumeSplit(useAppStore.getState(), source)) {
      closeTerminalTab(source.tabId, {
        reason: 'user',
        // Continuing is the user's consent to stop this pane's agent, so only other panes' work asks.
        ...(consents && bindings[leafId] ? { consentedPtyId: bindings[leafId] } : {}),
        // The chat opens in this worktree, so emptying it must not leave it.
        preserveWorktreeSelection: true,
        onCancel: cancel,
        beforeClose
      })
      return
    }
    if (consents) {
      closePane()
    } else {
      guardRunningTerminalClose({
        terminalTabId: tabId,
        leafId,
        worktreeId,
        onClose: closePane,
        onCancel: cancel
      })
    }
  })
}
