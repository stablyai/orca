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
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  captureTerminalSurfaceIdentity,
  isRetainedTerminalSurfaceIdentity
} from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { CliChatResumeSource } from './cli-chat-resume-source'

export type CliChatResumeCloseHooks = {
  /** Last, once every other question is answered: false when the person said no after all. */
  recheck: () => Promise<boolean>
  /** The host answered for every pane; what follows waits on the user or on the exits. */
  prepared: () => void
  closing: () => void
  /** The user agreed to close, but the terminal changed first, so it stays open; the run
   *  decides whether it, or a newer continuation of the tab, answers. */
  refused: () => void
}

/** The panes the close takes, as the host names them: a split's own pane, else every bound pane of its tab. */
export function cliChatResumeClosingPaneKeys(
  state: AppState,
  source: CliChatResumeSource
): string[] {
  return closingLeaves(state, source).map((leaf) => toHostSessionPaneKey(`${source.tabId}:${leaf}`))
}

/** Whether other panes stay on screen, so only the source's own closes. */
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
  if (isCliChatResumeSplit(state, source)) {
    return [leafId]
  }
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  return [...new Set([leafId, ...Object.keys(bindings).filter((leaf) => bindings[leaf])])]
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
    let started = false
    let recheck: 'due' | 'running' | 'done' = 'due'
    const cancel = () => {
      if (started) {
        return
      }
      signal.removeEventListener('abort', cancel)
      resolve(false)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const beforeClose = (): boolean => {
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
      if (recheck === 'due') {
        recheck = 'running'
        void hooks.recheck().then((holds) => {
          recheck = 'done'
          if (!holds) {
            cancel()
            return
          }
          hooks.prepared()
          close()
        }, reject)
        return false
      }
      started = true
      signal.removeEventListener('abort', cancel)
      // Skip the already-checked compatibility await so every handle's wait is sent before close.
      // Any settled wait proceeds: the create's own writer check refuses a terminal still holding it.
      const exited = Promise.allSettled(
        terminals.map((terminal) =>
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
      hooks.closing()
      void exited.then(() => resolve(!signal.aborted))
      return true
    }
    const onCancel = (): void => {
      if (recheck !== 'running') {
        cancel()
      }
    }
    const close = (): void => {
      const isAnswered = recheck === 'done'
      if (split) {
        closeSplit(isAnswered)
        return
      }
      closeTerminalTab(source.tabId, {
        reason: 'user',
        ...(isAnswered ? { force: true, skipRunningProcessConfirm: true } : {}),
        // The person agreed to stop this pane's agent, so only another job in it asks.
        ...(consents && bindings[leafId] ? { consentedPtyId: bindings[leafId] } : {}),
        // The chat opens in this worktree, so emptying it must not leave it.
        preserveWorktreeSelection: true,
        onCancel,
        beforeClose
      })
    }
    const closePane = (): void => {
      if (!beforeClose()) {
        onCancel()
      } else {
        closeTerminalSplitPane({
          paneKey: source.paneKey,
          worktreeId: source.workspaceId,
          tabId: source.tabId,
          leafId
        })
      }
    }
    const closeSplit = (isAnswered: boolean): void => {
      if (consents || isAnswered) {
        closePane()
        return
      }
      guardRunningTerminalClose({
        terminalTabId: source.tabId,
        leafId,
        worktreeId: source.workspaceId,
        onClose: closePane,
        onCancel
      })
    }
    close()
  })
}
