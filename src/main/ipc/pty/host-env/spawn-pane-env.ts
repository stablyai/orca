import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { mkdir } from 'node:fs/promises'
import {
  buildJcodeRuntimeDirEnv,
  JCODE_RUNTIME_DIR_ENV_KEY
} from '../../../../shared/agent-launch/startup/jcode-runtime-dir'
import { applyScrubSafeAgentEnvAliases } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'

export type PtySpawnPane = {
  paneKey: string
  tabId: string | undefined
  worktreeId: string | undefined
}

export function ptySpawnPaneFromIds(ids: {
  tabId?: string
  leafId?: string
  worktreeId?: string
}): PtySpawnPane | null {
  const { tabId, leafId } = ids
  if (
    typeof tabId !== 'string' ||
    !isValidTerminalTabId(tabId) ||
    typeof leafId !== 'string' ||
    !isTerminalLeafId(leafId)
  ) {
    return null
  }
  return { paneKey: makePaneKey(tabId, leafId), tabId, worktreeId: ids.worktreeId }
}

type PtySpawnPaneEnvArgs = {
  /** Null when the spawn's own tab+leaf ids don't name a valid pane. */
  pane: PtySpawnPane | null
  jcodeRuntimeDir: string | undefined
}

export function stampPtySpawnPaneEnv(
  env: Record<string, string> | undefined,
  args: PtySpawnPaneEnvArgs
): void {
  if (!env) {
    return
  }
  const { pane } = args
  if (!pane) {
    // Shell/hook identity must name this spawn's own pane, never an unproved renderer key.
    delete env.ORCA_PANE_KEY
    delete env.ORCA_TAB_ID
    delete env.ORCA_WORKTREE_ID
    delete env.ORCA_AGENT_LAUNCH_TOKEN
    applyScrubSafeAgentEnvAliases(env)
    return
  }
  env.ORCA_PANE_KEY = pane.paneKey
  if (pane.tabId !== undefined) {
    env.ORCA_TAB_ID = pane.tabId
  } else {
    delete env.ORCA_TAB_ID
  }
  if (pane.worktreeId !== undefined) {
    // The shell and the CLI in it name the folder they run in: a teammate's own workspace, its Home.
    env.ORCA_WORKTREE_ID = physicalWorkspaceOf(pane.worktreeId)
  } else {
    delete env.ORCA_WORKTREE_ID
  }
  // A failed managed-dir preparation must leave a working caller directory intact.
  if (args.jcodeRuntimeDir !== undefined) {
    env[JCODE_RUNTIME_DIR_ENV_KEY] = args.jcodeRuntimeDir
  }
  // Why: SSH relay spawns skip the local/daemon env builders that otherwise mirror these.
  applyScrubSafeAgentEnvAliases(env)
}

/** Window local providers validate asynchronously; daemon spawns prepare the directory asynchronously here. */
export async function selectWindowJcodeRuntimeDir(
  paneKey: string,
  isDaemonHostSpawn: boolean
): Promise<string | undefined> {
  const runtimeDir = buildJcodeRuntimeDirEnv(paneKey)?.[JCODE_RUNTIME_DIR_ENV_KEY]
  if (runtimeDir === undefined) {
    return undefined
  }
  if (isDaemonHostSpawn) {
    try {
      await mkdir(runtimeDir, { recursive: true })
    } catch {
      // Directory failure must not prevent an ordinary shell from opening.
      return undefined
    }
  }
  return runtimeDir
}
