import { readdir } from 'node:fs/promises'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import { getOwnedAgentBrowserSocketDirectory } from '../browser/agent-browser/helper-process/agent-browser-process-environment'

/** Reclaim browser daemons orphaned by prior crashes/SIGKILL without loading the bridge when empty. */
export async function sweepOrphanedAgentBrowserSessionsIfPresent(
  userDataPath: string,
  ensureBridge: () => Promise<AgentBrowserBridge | null>
): Promise<void> {
  if (process.env.ORCA_DISABLE_AGENT_BROWSER_SWEEP === '1') {
    return
  }
  const socketDir = getOwnedAgentBrowserSocketDirectory({
    inheritedEnv: process.env,
    platform: process.platform,
    userDataPath
  })
  if (!socketDir) {
    return
  }
  try {
    if ((await readdir(socketDir)).length === 0) {
      return
    }
    await (await ensureBridge())?.sweepOrphanedSessions()
  } catch {
    // Missing socket directory or transient sweep failure: nothing to reclaim on startup.
  }
}
