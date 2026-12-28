import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundProcess,
  requiresVerifiedForegroundAgent
} from '../../../../../../shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '../../../../../../shared/agent-status/process/shell-process-detection'
import { useAppStore } from '@/store/index'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { createAgentPtyOwnership, type AgentPtyOwnership } from './agent-pty-ownership'

// Prefer idle titles, then matching foreground process, then a non-shell child after grace; bound waiting so missing binaries cannot hang Use.
export type AgentReadyReason = 'title-idle' | 'foreground-match' | 'child-process' | 'timeout'

export type AgentReadyResult = {
  ready: boolean
  reason: AgentReadyReason
}

const DEFAULT_TIMEOUT_MS = 5000
const POLL_INTERVAL_MS = 120

function resolvePrimaryPtyId(tabId: string): string | null {
  const state = useAppStore.getState()
  const ptyIds = state.ptyIdsByTabId[tabId]
  return ptyIds?.[0] ?? null
}

function titleSuggestsReady(tabId: string): boolean {
  const state = useAppStore.getState()
  const paneTitles = state.runtimePaneTitlesByTabId[tabId]
  const titles: string[] = []
  if (paneTitles) {
    for (const title of Object.values(paneTitles)) {
      if (title) {
        titles.push(title)
      }
    }
  }
  // Before pane title handlers mount, use the persisted tab title; the small tab map is safe to scan at poll rate.
  if (titles.length === 0) {
    for (const tabs of Object.values(state.tabsByWorktree)) {
      const tab = tabs.find((t) => t.id === tabId)
      if (tab?.title) {
        titles.push(tab.title)
        break
      }
    }
  }
  return titles.some((title) => detectAgentStatusFromTitle(title) === 'idle')
}

/** Resolve readiness by idle title, matching process or non-shell child after grace. Timeout resolves ready:false; never rejects. */
export async function waitForAgentReady(
  tabId: string,
  agent: TuiAgent,
  opts?: { timeoutMs?: number; ownership?: AgentPtyOwnership }
): Promise<AgentReadyResult> {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const requiresVerification = requiresVerifiedForegroundAgent(agent)
  const deadline = Date.now() + timeoutMs
  let ownership = opts?.ownership ?? null
  let attempt = 0

  while (Date.now() < deadline) {
    if (attempt > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, POLL_INTERVAL_MS))
    }
    attempt += 1

    if (!requiresVerification && titleSuggestsReady(tabId)) {
      return { ready: true, reason: 'title-idle' }
    }

    const ptyId = resolvePrimaryPtyId(tabId)
    if (!ptyId) {
      continue
    }

    try {
      const process = await inspectRuntimeTerminalProcess(ptyId)
      if (requiresVerification) {
        ownership ??= createAgentPtyOwnership(ptyId, agent)
        if (ownership.agent === agent && ownership.accepts(ptyId, process)) {
          return { ready: true, reason: 'foreground-match' }
        }
        continue
      }
      const foreground = process.foregroundProcess?.toLowerCase() ?? ''
      if (isAgentForegroundProcess(foreground, agent, process)) {
        return { ready: true, reason: 'foreground-match' }
      }

      // Non-shell children can be startup ls/git; delay this weakest signal and reject it while foreground is a shell or unread.
      if (
        attempt >= 4 &&
        foreground.trim() &&
        !isShellProcess(foreground) &&
        process.hasChildProcesses
      ) {
        return { ready: true, reason: 'child-process' }
      }
    } catch {
      // Swallow transient PTY inspection errors and keep polling.
    }
  }

  return { ready: false, reason: 'timeout' }
}
