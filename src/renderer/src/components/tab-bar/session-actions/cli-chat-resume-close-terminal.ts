import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  collectLeafPtyIds,
  collectTabPtyIds
} from '../../terminal/tab-lifecycle/terminal-close-ptys'
import { guardRunningTerminalClose } from '../../terminal/tab-lifecycle/running-terminal-close-guard'
import { closeTerminalSplitPane } from '../../right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { closeTerminalTab } from '../../terminal/tab-lifecycle/terminal-tab-actions'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import {
  captureTerminalSurfaceIdentity,
  isRetainedTerminalSurfaceIdentity
} from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { TerminalCloseClaim } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { CliChatResumeSource } from './cli-chat-resume-source'

export type CliChatResumeCloseHooks = {
  /** The host answered for every pane; what follows waits on the user or on the exits. */
  prepared: () => void
  /** Reads the terminal once more and holds it for one close attempt; null when it stays open. */
  claim: () => Promise<(TerminalCloseClaim & { hostHolds: boolean }) | null>
  release: (claimId: string) => void
  closing: () => void
  /** The host refused the attempt, so the terminal runs on until the next claim. */
  reopened: () => void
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
export function isCliChatResumeSplit(state: AppState, source: CliChatResumeSource): boolean {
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
  const split = isCliChatResumeSplit(state, source)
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
  return await new Promise<boolean>((resolve, reject) => {
    let [started, settling] = [false, false]
    const cancel = () => {
      if (started) {
        return
      }
      signal.removeEventListener('abort', cancel)
      resolve(false)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const stillStands = (): boolean => {
      const current = useAppStore.getState()
      const currentPtyIds = closingPtyIds(current, source)
      if (
        started ||
        signal.aborted ||
        !isCurrent() ||
        currentPtyIds.length !== ptyIds.length ||
        currentPtyIds.some((id) => !ptyIds.includes(id)) ||
        originals.some((original) => {
          if (!original) {
            return true
          }
          const next = captureTerminalSurfaceIdentity(
            current,
            source.workspaceId,
            source.tabId,
            original.leafId
          )
          return !next || !isRetainedTerminalSurfaceIdentity(original, next)
        })
      ) {
        if (!started) {
          hooks.refused()
        }
        return false
      }
      return true
    }
    const beginClose = (): void => {
      started = true
      signal.removeEventListener('abort', cancel)
      hooks.closing()
    }
    const finishAfterExit = (): void => {
      // Any settled wait proceeds: the create's own writer check refuses a terminal still holding it.
      const exited = Promise.allSettled(
        terminals.map((terminal) =>
          callRuntimeRpc(
            target,
            'terminal.wait',
            // Outlasts the host's explicit-close stop, so a slow stop isn't read as running.
            { terminal: terminal.handle, for: 'exit', timeoutMs: 30_000 },
            // Skips the already-checked compatibility await so every wait is sent before the close.
            { signal, timeoutMs: 31_000, skipCompatibilityCheck: true }
          )
        )
      )
      void exited.then(() => resolve(!signal.aborted))
    }
    /** False when the host refused: the attempt lapsed, or someone typed since. */
    const stopOnHost = async (closing: TerminalCloseClaim): Promise<boolean> => {
      const { suppressPtyExit, consumeSuppressedPtyExit } = useAppStore.getState()
      const { handle, incarnationId } = terminals[0]
      let stopped = false
      // The exit is this close's own, so the pane must not close itself on it.
      ptyIds.forEach(suppressPtyExit)
      try {
        const params = {
          terminal: handle,
          expectedIncarnationId: incarnationId ?? undefined,
          closing
        }
        const { close } = await callRuntimeRpc(target, 'terminal.close', params)
        stopped = !close.refused
        return stopped
      } finally {
        if (!stopped) {
          ptyIds.forEach(consumeSuppressedPtyExit)
        }
      }
    }
    /** The host stops the terminal before its pane goes, so whatever it refuses is still on screen. */
    const closeClaimed = async (): Promise<void> => {
      for (let claim = await hooks.claim(); claim; claim = await hooks.claim()) {
        const { id, typed, hostHolds } = claim
        if (!stillStands()) {
          hooks.release(id)
          break
        }
        hooks.prepared()
        beginClose()
        if (!hostHolds || (await stopOnHost({ id, typed }))) {
          finishAfterExit()
          closeSurface()
          return
        }
        started = false
        hooks.reopened()
      }
      cancel()
    }
    const beforeClose = (): boolean => {
      if (settling || !stillStands()) {
        return false
      }
      if (consents) {
        settling = true
        void closeClaimed().catch(reject)
        return false
      }
      beginClose()
      finishAfterExit()
      return true
    }
    const onCancel = (): void => (settling ? undefined : cancel())
    const { paneKey, workspaceId: worktreeId, tabId } = source
    const closeSurface = (): void => {
      if (split) {
        closeTerminalSplitPane({ paneKey, worktreeId, tabId, leafId })
      } else {
        closeTerminalTab(tabId, {
          reason: 'user',
          force: true,
          skipRunningProcessConfirm: true,
          preserveWorktreeSelection: true
        })
      }
    }
    if (!split) {
      closeTerminalTab(source.tabId, {
        reason: 'user',
        // Continuing is the user's consent to stop this pane's agent, so only other panes' work asks.
        ...(consents && bindings[leafId] ? { consentedPtyId: bindings[leafId] } : {}),
        // The chat opens in this worktree, so emptying it must not leave it.
        preserveWorktreeSelection: true,
        onCancel,
        beforeClose
      })
      return
    }
    const closePane = (): void => (beforeClose() ? closeSurface() : onCancel())
    if (consents) {
      closePane()
    } else {
      guardRunningTerminalClose({
        terminalTabId: tabId,
        leafId,
        worktreeId,
        onClose: closePane,
        onCancel
      })
    }
  })
}
