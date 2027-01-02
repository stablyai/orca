import { setTimeout as delay } from 'node:timers/promises'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  freshLaunchPtyId,
  type TerminalReadinessCreation
} from '../../../terminal/wait/launched-agent-composer-readiness'
import {
  failOnLaunchedAgentExit,
  LaunchedAgentExitedError,
  type LaunchedAgentExitRuntime
} from '../../../terminal/wait/launched-agent-exit-watch'

/** A login shell can be slow to load; one without command marks never says that the command began. */
const COMMAND_START_TIMEOUT_MS = 10_000
/** A missing or broken agent is back at the shell well before this. */
const STARTED_AFTER_MS = 2_000

/** What the shell said when it came back without the agent; null once the launch command keeps running, and
 *  wherever this host can't tell. */
export async function readFailedAgentStart(
  runtime: LaunchedAgentExitRuntime,
  launch: {
    handle: string
    agent: TuiAgent
    terminalCreation?: TerminalReadinessCreation
    signal?: AbortSignal
  }
): Promise<string | null> {
  const ptyId = freshLaunchPtyId(launch.handle, launch.terminalCreation)
  if (!ptyId) {
    return null
  }
  try {
    await failOnLaunchedAgentExit(
      runtime,
      ptyId,
      launch.agent,
      launch.signal,
      async (signal, commandStarted) => {
        await Promise.race([commandStarted, delay(COMMAND_START_TIMEOUT_MS, undefined, { signal })])
        await delay(STARTED_AFTER_MS, undefined, { signal })
      }
    )
    return null
  } catch (error) {
    return error instanceof LaunchedAgentExitedError ? error.message : null
  }
}
