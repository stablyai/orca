import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { collectTabPtyIds } from '../../terminal/tab-lifecycle/running-terminal-close-guard'
import { closeTerminalTab } from '../../terminal/tab-lifecycle/terminal-tab-actions'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  captureTerminalSurfaceIdentity,
  isRetainedTerminalSurfaceIdentity,
  type TerminalSurfaceCloseIdentity
} from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalWait
} from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { CliChatResumeSource } from './cli-chat-resume-source'

export type CliChatResumeCloseHooks = {
  /** The host answered for every pane; what follows waits on the user or on the exits. */
  prepared: () => void
  closing: () => void
  /** The user agreed to close, but the terminal changed first, so it stays open; the run
   *  decides whether it, or a newer continuation of the tab, answers. */
  refused: () => void
}

/** The panes the close takes, as the host names them: the source's and every bound pane of its tab. */
export function cliChatResumeClosingPaneKeys(
  state: AppState,
  source: CliChatResumeSource
): string[] {
  return closingLeaves(state, source).map((leaf) => toHostSessionPaneKey(`${source.tabId}:${leaf}`))
}

function closingLeaves(state: AppState, source: CliChatResumeSource): string[] {
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  return [...new Set([leafId, ...Object.keys(bindings).filter((leaf) => bindings[leaf])])]
}

/** Taken before the chat launch, so a pane restarted in place while it runs fails the close's checks. */
export function captureCliChatResumeSurfaces(
  state: AppState,
  source: CliChatResumeSource
): (TerminalSurfaceCloseIdentity | null)[] {
  return closingLeaves(state, source).map((leaf) =>
    captureTerminalSurfaceIdentity(state, source.workspaceId, source.tabId, leaf)
  )
}

export async function closeCliChatResumeTerminal(
  source: CliChatResumeSource,
  originals: (TerminalSurfaceCloseIdentity | null)[],
  isCurrent: () => boolean,
  hooks: CliChatResumeCloseHooks,
  signal: AbortSignal,
  /** False when the pane runs a job other than the agent, so the running-process prompt asks. */
  consents = true
): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(source.executionHostId)
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const state = useAppStore.getState()
  const ptyIds = collectTabPtyIds(state, source.tabId)
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  const leaves = closingLeaves(state, source)
  if (
    !target ||
    originals.length !== leaves.length ||
    originals.some((original, index) => original?.leafId !== leaves[index]) ||
    ptyIds.some((id) => !Object.values(bindings).includes(id))
  ) {
    throw new Error('terminal unavailable')
  }
  const terminals = await Promise.all(
    leaves.map(async (leaf) => {
      const { terminal } = await callRuntimeRpc<{ terminal: RuntimeTerminalResolvePane }>(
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
    closeTerminalTab(source.tabId, {
      reason: 'user',
      // Continuing is the user's consent to stop this pane's agent, so only other panes' work asks.
      ...(consents && bindings[leafId] ? { consentedPtyId: bindings[leafId] } : {}),
      // The chat opens in this worktree, so emptying it must not leave it.
      preserveWorktreeSelection: true,
      onCancel: cancel,
      // A tab closed elsewhere while a prompt or probe was pending reports closed, not cancelled.
      onClosed: cancel,
      beforeClose: () => {
        const current = useAppStore.getState()
        const currentPtyIds = collectTabPtyIds(current, source.tabId)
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
        started = true
        signal.removeEventListener('abort', cancel)
        // Skip the already-checked compatibility await so every handle's wait is sent before close.
        // Any settled wait proceeds: the create's own writer check refuses a terminal still holding it.
        const exited = Promise.allSettled(
          terminals.map((terminal) =>
            callRuntimeRpc<{ wait: RuntimeTerminalWait }>(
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
    })
  })
}
