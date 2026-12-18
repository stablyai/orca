import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { isShellProcess } from '../../../../../../shared/agent-status/process/shell-process-detection'
import {
  isAgentForegroundProcess,
  recognizeAgentProcess
} from '../../../../../../shared/agent-status/process/agent-process-recognition'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import {
  aiVaultHistoryAgents,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { conversationHostUnavailableError } from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { captureAiVaultSessionHost } from './ai-vault-session-deletability'
import { focusOriginalPaneTarget } from './ai-vault-original-pane-actions'
import {
  buildAiVaultOriginalPaneIndex,
  listResumableAiVaultSessionPaneCandidatesInIndex
} from './ai-vault-original-pane-index'

const RUNNING_AGENT_PROBE_TIMEOUT_MS = 3000

async function livePaneIsRunningAgent(
  terminalHandle: string | undefined,
  ptyId: string | undefined,
  session: Pick<AiVaultSession, 'agent' | 'executionHostId'>,
  conflictingForeground: boolean,
  isCurrent: () => boolean
): Promise<boolean> {
  // The runtime presence check alone cannot tell which agent occupies a reused pane.
  if (
    ptyId &&
    (getPtyExecutionHost(ptyId) ?? LOCAL_EXECUTION_HOST_ID) === session.executionHostId
  ) {
    const inspection = await withTimeoutResult(
      inspectRuntimeTerminalProcess(ptyId),
      RUNNING_AGENT_PROBE_TIMEOUT_MS
    )
    if (inspection.ok) {
      const process = inspection.value.foregroundProcess
      if (inspection.value.idleShellProven || (process && isShellProcess(process))) {
        return false
      }
      if (
        aiVaultHistoryAgents(session.agent).some((agent) =>
          isAgentForegroundProcess(process, agent)
        )
      ) {
        return true
      }
      if (recognizeAgentProcess(process) || inspection.value.reason === 'terminal_gone') {
        return false
      }
    }
  }
  const runtimeTarget = ipcOrRuntimeTargetForHostId(session.executionHostId)
  if (conflictingForeground || !terminalHandle || !runtimeTarget || !isCurrent()) {
    return false
  }
  try {
    const { isRunningAgent } = await callRuntimeRpc<{ isRunningAgent: boolean }>(
      runtimeTarget,
      'terminal.isRunningAgent',
      { terminal: terminalHandle },
      { timeoutMs: RUNNING_AGENT_PROBE_TIMEOUT_MS }
    )
    return isRunningAgent
  } catch {
    return false
  }
}

const pending = new Set<string>()

// Hold the same provider session through preparation and launch, including a second click.
export function beginAiVaultTerminalResume(session: AiVaultSession) {
  const agents = aiVaultHistoryAgents(session.agent)
  const key = JSON.stringify([session.executionHostId, agents[0], session.sessionId])
  if (pending.has(key)) {
    return null
  }
  const owner = captureAiVaultSessionHost(session)
  pending.add(key)

  async function focusExisting(): Promise<boolean> {
    const checked = new Map<string, boolean>()
    // A process can move or exit while we wait. Confirm the replacement once.
    for (let pass = 0; pass <= 2; pass++) {
      if (!owner.isCurrent()) {
        throw conversationHostUnavailableError()
      }
      const state = useAppStore.getState()
      const candidates = listResumableAiVaultSessionPaneCandidatesInIndex(
        buildAiVaultOriginalPaneIndex(state),
        session
      )
      const probes: Promise<void>[] = []
      for (const { target, liveEntry } of candidates) {
        const foreground = state.paneForegroundAgentByPaneKey[target.paneKey]
        const conflict = Boolean(
          foreground?.shellForeground ||
          (foreground?.agentEvidence === 'process-read' &&
            foreground.agent &&
            !agents.some((agent) => agent === foreground.agent))
        )
        if (!liveEntry && conflict) {
          continue
        }
        const ptyId = state.terminalLayoutsByTabId[target.tabId]?.ptyIdsByLeafId?.[target.leafId]
        const id = JSON.stringify([
          target.paneKey,
          target.worktreeId,
          liveEntry?.terminalHandle,
          ptyId,
          conflict
        ])
        if (!liveEntry || checked.get(id)) {
          // Navigation may be delegated. That still rules out starting another writer.
          focusOriginalPaneTarget(target, session.executionHostId)
          return true
        }
        if (!checked.has(id)) {
          if (pass === 2) {
            throw conversationHostUnavailableError()
          }
          probes.push(
            livePaneIsRunningAgent(
              liveEntry.terminalHandle,
              ptyId,
              session,
              conflict,
              owner.isCurrent
            ).then((running) => {
              checked.set(id, running)
            })
          )
        }
      }
      if (!probes.length) {
        return false
      }
      await Promise.all(probes)
    }
    return false
  }

  return { focusExisting, finish: () => pending.delete(key) }
}
