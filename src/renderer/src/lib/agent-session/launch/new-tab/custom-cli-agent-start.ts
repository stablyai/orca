import { useAppStore } from '@/store/index'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { observeAgentForegroundInPty } from '@/lib/agent-session/messaging/paste/agent-exited-shell-check'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'

const START_TIMEOUT_MS = 10_000
// Why: a CLI that rejects its config or arguments can take seconds to exit.
const STAYED_RUNNING_MS = 5_000
const POLL_INTERVAL_MS = 250

async function isCommandRunning(ptyId: string): Promise<boolean> {
  const foreground = await observeAgentForegroundInPty(ptyId)
  if (foreground !== 'unknown') {
    return foreground === 'non-shell'
  }
  try {
    const { foregroundProcess, hasChildProcesses } = await inspectRuntimeTerminalProcess(ptyId)
    // Windows and remote hosts can name the shell while a wrapped CLI runs under it.
    return Boolean(foregroundProcess && (!isShellProcess(foregroundProcess) || hasChildProcesses))
  } catch {
    return false
  }
}

/** Whether the tab's launch command started and stayed running, so a prompt in its arguments reached the agent. */
export async function customCliAgentStayedRunning(tabId: string): Promise<boolean> {
  const giveUpAt = Date.now() + START_TIMEOUT_MS
  let runningSince: number | null = null
  for (;;) {
    const ptyId = useAppStore.getState().ptyIdsByTabId[tabId]?.[0]
    const running = ptyId ? await isCommandRunning(ptyId) : false
    const now = Date.now()
    if (!running) {
      runningSince = null
      if (now >= giveUpAt) {
        return false
      }
    } else {
      runningSince ??= now
      if (now - runningSince >= STAYED_RUNNING_MS) {
        return true
      }
    }
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, POLL_INTERVAL_MS))
  }
}
