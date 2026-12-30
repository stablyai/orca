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
import { TERMINAL_CLOSE_CLAIM_BUDGET_MS } from '#shared/agent-session/view/terminal-chat-move'
import type { CliChatResumeSource } from './cli-chat-resume-source'

const MAX_CLOSE_RECHECKS = 2

export type CliChatResumeCloseHooks = {
  recheck: () => Promise<boolean>
  claimHolds?: () => boolean
  prepared: () => void
  closing: () => void
  refused: () => void
}

export function cliChatResumeClosingPaneKeys(
  state: AppState,
  source: CliChatResumeSource
): string[] {
  return closingLeaves(state, source).map((leaf) => toHostSessionPaneKey(`${source.tabId}:${leaf}`))
}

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
    let started = false
    let recheck: 'due' | 'running' | 'done' = 'due'
    let [rechecks, recheckedAt] = [0, 0]
    const claimExpired = () =>
      hooks.claimHolds
        ? !hooks.claimHolds()
        : Date.now() - recheckedAt >= TERMINAL_CLOSE_CLAIM_BUDGET_MS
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
      const changed = originals.some((orig) => {
        const next =
          orig &&
          captureTerminalSurfaceIdentity(current, source.workspaceId, source.tabId, orig.leafId)
        return !orig || !next || !isRetainedTerminalSurfaceIdentity(orig, next)
      })
      if (
        started ||
        signal.aborted ||
        !isCurrent() ||
        currentPtyIds.length !== ptyIds.length ||
        currentPtyIds.some((id) => !ptyIds.includes(id)) ||
        changed
      ) {
        if (!started) {
          hooks.refused()
        }
        return false
      }
      if (recheck === 'running') {
        return false
      }
      if (recheck === 'due' || claimExpired()) {
        if (recheck === 'done' && rechecks >= MAX_CLOSE_RECHECKS) {
          hooks.refused()
          return false
        }
        recheck = 'running'
        rechecks += 1
        void hooks.recheck().then((holds) => {
          if (holds && !signal.aborted) {
            recheck = 'done'
            recheckedAt = Date.now()
            hooks.prepared()
            close(true)
          } else {
            recheck = 'due'
            cancel()
          }
        }, reject)
        return false
      }
      started = true
      signal.removeEventListener('abort', cancel)
      const exited = Promise.allSettled(
        terminals.map((t) =>
          callRuntimeRpc(
            target,
            'terminal.wait',
            { terminal: t.handle, for: 'exit', timeoutMs: 30_000 },
            { signal, timeoutMs: 31_000, skipCompatibilityCheck: true }
          )
        )
      )
      hooks.closing()
      void exited.then(() => resolve(!signal.aborted))
      return true
    }
    const onCancel = (): void => (recheck === 'running' ? undefined : cancel())
    const closePane = (): void => {
      if (!beforeClose()) {
        onCancel()
        return
      }
      const { paneKey, workspaceId: worktreeId, tabId } = source
      closeTerminalSplitPane({ paneKey, worktreeId, tabId, leafId })
    }
    const close = (isAnswered: boolean): void => {
      if (split && (consents || isAnswered)) {
        closePane()
      } else if (split) {
        guardRunningTerminalClose({
          terminalTabId: source.tabId,
          leafId,
          worktreeId: source.workspaceId,
          onClose: closePane,
          onCancel
        })
      } else {
        closeTerminalTab(source.tabId, {
          reason: 'user',
          force: isAnswered,
          skipRunningProcessConfirm: isAnswered,
          ...(consents && bindings[leafId] ? { consentedPtyId: bindings[leafId] } : {}),
          preserveWorktreeSelection: true,
          onCancel,
          beforeClose
        })
      }
    }
    close(false)
  })
}
