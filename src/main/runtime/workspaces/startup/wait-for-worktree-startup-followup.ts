import type { WorktreeStartupFollowup } from './runtime-worktree-agent-startup'
import {
  deliverTerminalAgentLaunchPrompt,
  writePrePastePrefix,
  type TerminalPromptRuntime
} from '../../rpc/methods/agent-launch/agent-launch-terminal-prompt'
import { assertAgentPromptRequestActive } from '../../terminal/input/agent-prompt-signals'
import type { TerminalReadinessCreation } from '../../terminal/wait/launched-agent-composer-readiness'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { isAgentForegroundProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupReadinessHost } from './runtime-worktree-startup-readiness'

export async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupReadinessHost,
  handle: string,
  agent: TuiAgent,
  signal?: AbortSignal
): Promise<string | null> {
  const ptyId = host.getPtyId(handle)
  if (!ptyId) {
    return null
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (signal?.aborted) {
      return null
    }
    try {
      if (await startupAgentInFront(host, ptyId, agent, attempt >= 4)) {
        return ptyId
      }
    } catch {
      // Ignore transient PTY inspection failures and keep polling.
    }
  }
  return null
}

async function startupAgentInFront(
  host: WorktreeStartupReadinessHost,
  ptyId: string,
  agent: TuiAgent,
  allowChild: boolean
): Promise<boolean> {
  const name = await host.getForegroundProcess(ptyId)
  return (
    isAgentForegroundProcess(name, agent) ||
    (allowChild &&
      !isShellProcess(name ?? '') &&
      ((await host.hasChildProcesses?.(ptyId).catch(() => false)) ?? false))
  )
}

export type StartupFollowupPromptOptions = {
  signal?: AbortSignal
  agentLaunch?: boolean
  terminalCreation?: TerminalReadinessCreation
  assertBeforePromptWrite?: () => void
}

/** A post-start agent's first prompt: its process in front can still drop typed text (#10336). */
export async function deliverStartupFollowupPrompt(
  runtime: TerminalPromptRuntime,
  host: WorktreeStartupReadinessHost,
  handle: string,
  { agent, prompt, beforePaste }: WorktreeStartupFollowup,
  options: StartupFollowupPromptOptions = {}
): Promise<boolean> {
  const { signal, assertBeforePromptWrite } = options
  try {
    assertAgentPromptRequestActive(signal)
    const ptyId = host.getPtyId(handle)
    const identity = ptyId ? runtime.launchedAgentTerminalIdentity?.(ptyId) : undefined
    const current = (id: string) => {
      assertAgentPromptRequestActive(signal)
      assertBeforePromptWrite?.()
      return (
        !!ptyId &&
        id === ptyId &&
        host.getPtyId(handle) === id &&
        runtime.launchedAgentTerminalIdentity?.(id) === identity
      )
    }
    const write = (id: string, data: string, afterWait: () => Promise<boolean>) =>
      current(id) && host.write(id, data, 'launch', () => current(id), afterWait)
    // Where no read proves the agent in front (Windows), its process must be seen first: a lone shell's prompt also reads as ready.
    if (ptyId && runtime.launchedAgentHostProvesAgent?.(ptyId) === false) {
      if (!(await waitForWorktreeStartupFollowup(host, handle, agent, signal))) {
        console.warn(
          '[agent-startup] agent did not come to the front; its prompt was not delivered'
        )
        return false
      }
      // WSL and SSH-to-Windows cannot prove a lone shell either: keep their typed follow-up; agent.launch refused there.
      if (!options.agentLaunch && runtime.launchedAgentHostProvesShellAlone?.(ptyId) !== true) {
        const send = (id: string, data: string) =>
          write(id, data, async () => current(id) && startupAgentInFront(host, id, agent, true))
        await writePrePastePrefix({
          beforePaste,
          ptyId,
          write: send,
          beforeWrite: () => assertBeforePromptWrite?.(),
          signal
        })
        assertAgentPromptRequestActive(signal)
        assertBeforePromptWrite?.()
        return (await send(ptyId, `${prompt}\r`)) !== false
      }
    }
    return await deliverTerminalAgentLaunchPrompt({
      runtime,
      handle,
      agent,
      freshLaunch: true,
      terminalCreation: options.terminalCreation,
      text: prompt,
      unprovableHost: 'write-if-shell-provable',
      beforePaste,
      writeBeforePaste: write,
      assertBeforePromptWrite,
      signal
    })
  } catch (error) {
    console.warn('[agent-startup] failed to deliver the startup prompt:', error)
    return false
  }
}
