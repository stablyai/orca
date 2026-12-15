import { readdir } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { parseAppSshPtyId } from '../../../shared/remote-runtime/ssh/ssh-pty-id'
import { getPtyExecutionHost } from '../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import { hasErrorCode } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { shortDaemonSocketDir } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { getDaemonRuntimeDirPath, probeDaemonSocket } from '../../daemon/launch/daemon-launch-paths'
import { legacyDaemonMayStillRun } from '../../daemon/launch/daemon-legacy-process-liveness'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { relayRuntimeDirFor } from '../../daemon/provider-relay/lazy-relay-daemon-host'
import type { Store } from '../../persistence/loading-store/store'

const DAEMON_ARTIFACT_PATTERN = /^daemon-v(\d+)\.(?:pid|token|sock)$/
const WINDOWS_ADMIN_RESTART_ARG = '--orca-restart-local-terminals-as-administrator'

function isLazyRelayPlatform(): boolean {
  return process.platform === 'darwin' || process.platform === 'linux'
}

function isLocalPersistedPtyId(ptyId: string | null | undefined): boolean {
  if (!ptyId || parseAppSshPtyId(ptyId)) {
    return false
  }
  const host = getPtyExecutionHost(ptyId)
  return host === null || host === LOCAL_EXECUTION_HOST_ID
}

export function hasPersistedLocalPtys(store: Store): boolean {
  const partitionIds: readonly WorkspaceSessionPartitionId[] =
    typeof store.getAllWorkspaceSessionPartitionIds === 'function'
      ? store.getAllWorkspaceSessionPartitionIds()
      : [LOCAL_EXECUTION_HOST_ID]
  for (const partitionId of partitionIds) {
    if (executionHostOfPartition(partitionId) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const session = store.getWorkspaceSession(partitionId)
    for (const layout of Object.values(session.terminalLayoutsByTabId ?? {})) {
      for (const ptyId of Object.values(layout?.ptyIdsByLeafId ?? {})) {
        if (isLocalPersistedPtyId(ptyId)) {
          return true
        }
      }
    }
    for (const tabs of Object.values(session.tabsByWorktree ?? {})) {
      for (const tab of tabs ?? []) {
        if (isLocalPersistedPtyId(tab.ptyId)) {
          return true
        }
      }
    }
  }
  return false
}

async function readDirOrMissing(dir: string): Promise<string[] | 'missing' | 'error'> {
  try {
    return await readdir(dir)
  } catch (error) {
    return hasErrorCode(error, 'ENOENT') ? 'missing' : 'error'
  }
}

/**
 * Non-spawning probe for any live or unverifiable daemon generation (current, legacy, or newer)
 * in `runtimeDir`. Fails closed (returns true) on unreadable directories or unproven PIDs.
 */
export async function hasLiveOrUnprovenDaemonInDir(
  runtimeDir: string,
  options: { checkCurrentSocket?: boolean } = {}
): Promise<boolean> {
  const uid = process.getuid?.()
  const dirs = [runtimeDir, ...(uid === undefined ? [] : [shortDaemonSocketDir(runtimeDir, uid)])]
  const versions = new Set<number>()
  const dirResults = await Promise.all(dirs.map(readDirOrMissing))
  for (const entries of dirResults) {
    if (entries === 'error') {
      return true
    }
    if (entries === 'missing') {
      continue
    }
    for (const name of entries) {
      const match = DAEMON_ARTIFACT_PATTERN.exec(name)
      if (!match) {
        continue
      }
      const version = Number(match[1])
      if (Number.isSafeInteger(version) && version > 0) {
        versions.add(version)
      }
    }
  }
  if (options.checkCurrentSocket !== false) {
    versions.add(PROTOCOL_VERSION)
  }
  if (versions.size === 0) {
    return false
  }
  const checks = await Promise.all(
    [...versions].map(async (version) => {
      const [socketAlive, pidMayRun] = await Promise.all([
        probeDaemonSocket(getDaemonSocketPath(runtimeDir, version)),
        legacyDaemonMayStillRun(runtimeDir, version)
      ])
      return socketAlive || pidMayRun
    })
  )
  return checks.some(Boolean)
}

/**
 * Desktop boots with zero live/unproven daemon sockets, zero persisted local PTYs, zero retained
 * Codex panes, and zero lazy-relay daemons can defer spawning `orcad` until first demand.
 */
export async function shouldDeferDesktopDaemonStartup(args: {
  isServeMode: boolean
  store: Store | null
  hasRetainedCodexPane: boolean
}): Promise<boolean> {
  if (args.isServeMode || !args.store || args.hasRetainedCodexPane) {
    return false
  }
  if (process.platform === 'win32' && process.argv.includes(WINDOWS_ADMIN_RESTART_ARG)) {
    return false
  }
  const e2eInitDelayMs = Number(process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS)
  if (Number.isFinite(e2eInitDelayMs) && e2eInitDelayMs > 0) {
    return false
  }
  if (hasPersistedLocalPtys(args.store)) {
    return false
  }
  let runtimeDir: string
  try {
    runtimeDir = getDaemonRuntimeDirPath()
  } catch {
    return false
  }
  const [hasPrimaryDaemon, hasLazyRelayDaemon] = await Promise.all([
    hasLiveOrUnprovenDaemonInDir(runtimeDir),
    isLazyRelayPlatform()
      ? hasLiveOrUnprovenDaemonInDir(relayRuntimeDirFor(runtimeDir))
      : Promise.resolve(false)
  ])
  return !hasPrimaryDaemon && !hasLazyRelayDaemon
}
