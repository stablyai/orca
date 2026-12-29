import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { observePtyOutput } from '@/lib/agent-session/messaging/paste/agent-draft-readiness'
import { withDeadline } from '@/lib/agent-session/messaging/paste/agent-paste-draft-wait'
import { observeAgentForegroundInPty } from '@/lib/agent-session/messaging/paste/agent-exited-shell-check'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { createOsc133CommandFinishedScanner } from '#shared/terminal/output/terminal-osc133-command-finished'

const PTY_SPAWN_TIMEOUT_MS = 8_000
// Why: a CLI that rejects its config or arguments can take seconds to exit.
const STAYED_RUNNING_MS = 5_000
// The shell's prompt commands (a git status, starship) lead the terminal just after a finish mark.
const SHELL_RETURN_SETTLE_MS = 1_000
const INSPECTION_TIMEOUT_MS = 2_000

/** Anything the host can't prove counts as not running, so the caller keeps its text. */
async function isCommandInFront(ptyId: string): Promise<boolean> {
  const read = async (): Promise<boolean> => {
    const foreground = await observeAgentForegroundInPty(ptyId)
    if (foreground !== 'unknown') {
      return foreground === 'non-shell'
    }
    const { foregroundProcess, childProcessEvidence } = await inspectRuntimeTerminalProcess(ptyId)
    // Windows and remote hosts can name the shell while a wrapped CLI runs under it.
    return Boolean(
      foregroundProcess &&
      (!isShellProcess(foregroundProcess) || childProcessEvidence === 'children')
    )
  }
  return (await withDeadline(read(), INSPECTION_TIMEOUT_MS).catch(() => false)) === true
}

/** Follows the shell's command marks, so profile scripts before the launch command don't count as the agent.
 * A fast launch can print its start mark before this attaches, and a shell nested in the agent leaks finish marks:
 * a finish counts once the shell is back in front, and without marks two reads in a row must find the command. */
function launchCommandStayedRunning(ptyId: string): Promise<boolean> {
  return new Promise((resolve) => {
    let started = false
    let stayedRunning = false
    let settled = false
    let stopObserving: (() => void) | null = null
    let exitCheck: ReturnType<typeof setTimeout> | null = null
    const finish = (running: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      globalThis.clearTimeout(deadline)
      if (exitCheck !== null) {
        globalThis.clearTimeout(exitCheck)
      }
      stopObserving?.()
      resolve(running)
    }
    let deadline: ReturnType<typeof setTimeout> | undefined
    const readUnmarked = (wasInFront: boolean | null): void => {
      globalThis.clearTimeout(deadline)
      deadline = globalThis.setTimeout(() => {
        void isCommandInFront(ptyId).then((inFront) => {
          // A start mark or a pending exit check decides instead.
          if (settled || started || exitCheck !== null) {
            return
          }
          if (wasInFront === null || (inFront && !wasInFront)) {
            readUnmarked(inFront)
          } else {
            finish(inFront)
          }
        })
      }, STAYED_RUNNING_MS)
    }
    const noteStarted = (): void => {
      if (!started && !settled) {
        started = true
        globalThis.clearTimeout(deadline)
        deadline = globalThis.setTimeout(() => {
          stayedRunning = true
          if (exitCheck === null) {
            finish(true)
          }
        }, STAYED_RUNNING_MS)
      }
    }
    const noteFinished = (): void => {
      exitCheck ??= globalThis.setTimeout(() => {
        void isCommandInFront(ptyId).then((running) => {
          exitCheck = null
          if (!running || stayedRunning) {
            finish(running)
          } else {
            noteStarted()
          }
        })
      }, SHELL_RETURN_SETTLE_MS)
    }
    readUnmarked(null)
    const scanner = createOsc133CommandFinishedScanner(noteFinished, noteStarted)
    stopObserving = observePtyOutput(ptyId, scanner.scan, () => {
      // Without output an exit goes unseen, so an earlier start mark no longer proves anything.
      if (!settled) {
        started = false
        readUnmarked(null)
      }
    })
  })
}

/** Starts watching in the same turn the PTY binds, before the pane drains its first output. */
function watchLaunchPty<T>(tabId: string, watch: (ptyId: string) => Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    let watching = false
    const bind = (): void => {
      const ptyId = useAppStore.getState().ptyIdsByTabId[tabId]?.[0]
      if (!ptyId || watching) {
        return
      }
      watching = true
      globalThis.clearTimeout(spawnTimer)
      unsubscribe()
      void watch(ptyId).then(resolve)
    }
    const spawnTimer = globalThis.setTimeout(() => {
      unsubscribe()
      resolve(null)
    }, PTY_SPAWN_TIMEOUT_MS)
    const unsubscribe = subscribeAppStoreKeys(['ptyIdsByTabId'], bind)
    bind()
  })
}

/** Whether the tab's launch command started and stayed running, so a prompt in its arguments reached the agent. */
export async function customCliAgentStayedRunning(tabId: string): Promise<boolean> {
  const stayedRunning = await watchLaunchPty(tabId, async (ptyId) => {
    const running = await launchCommandStayedRunning(ptyId)
    // Why: closing the launch pane ends the agent while a split keeps the tab open.
    return running && (useAppStore.getState().ptyIdsByTabId[tabId] ?? []).includes(ptyId)
  })
  return stayedRunning === true
}
