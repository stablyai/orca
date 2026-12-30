// Windows-only daily usage; gather registry/WSL state only while transmission is enabled. Reuse confirmed running distros, otherwise share one probe when user distros exist.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { isWslHostRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveLocalWorkspaceRuntime } from '../workspaces/execution-host/local-project-runtime-resolution'
import { getCachedWslAvailability } from '../wsl/discovery/wsl-availability'
import { noWslForMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-verification'
import { getCachedWslDistros } from '../wsl/discovery/distro-catalog'
import { listConfirmedRunningWslDistros } from '../wsl/discovery/wsl-background-distro-gate'
import { filterUserWslDistros } from '../wsl/discovery/wsl-distro-list-output'
import { peekConfirmedRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import { loadWindowsNativeRegistry, WINDOWS_REG_SZ } from '../windows/windows-native-registry'
import { readWslDistroRegistrations } from '../wsl/discovery/wsl-distro-registry-id'
import { listWslHostDistros } from '../wsl/host-lifecycle/wsl-host-distro-list'
import {
  wslHostsAppliedMovedProjects,
  wslHostsAppliedPolicyState,
  wslHostsGateOpen,
  wslHostsGateState
} from '../wsl/host-lifecycle/wsl-host-gate'
import { isForeignLink, readWorktreeLinks } from '../git/worktrees/removal/worktree-prune-guard'
import { currentWslMoveOrchestrator } from '../ipc/wsl/wsl-move-orchestrator-start'
import { isTelemetryEnabled, track } from './client'
import { wslMoveAutoMoveState } from './wsl-move-auto-move-state'
import { isWslHostsSettingOn } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import {
  wslBridgeHoldDetails,
  wslBridgeHoldReasons
} from '../wsl/host-lifecycle/wsl-host-setup-failures'
import {
  wslBridgeOfflineState,
  wslBridgeStaysOnReason
} from '../wsl/host-lifecycle/wsl-bridge-offline-rollout'
import {
  buildWslUsageSnapshot,
  classifyLocalWslProject,
  isOnUnknownDrive,
  type WslUsageSnapshotInput
} from './wsl-usage-snapshot'
import { wasProfileServedByOrcaServe } from '../wsl/host-lifecycle/orca-serve-profile-marker'
import { collectWslProjects, type WslUsageStore } from './wsl-usage-projects'
import { wasDefaultWslCliUsedLately } from '../git/command-runner/hosted-cli/default-wsl-cli-use'
import {
  countUnmovableBridgeProjects,
  isFloatingFolderInDistro
} from './wsl-usage-unmovable-projects'
import { gatherWslUsageMoveState } from './wsl-usage-move-state'
import { countDistrosWithUnprovenLegacyAuth } from '../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-free-distros'
import { legacyWslAuthDrainOutcomeCounts } from '../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-drain-outcomes'

export const WSL_USAGE_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000
// Hourly ticks compare time only; gathering stays at most daily.
const RECHECK_MS = 60 * 60 * 1000
const STAMP_FILE = 'wsl-usage-telemetry.json'
const WSL_MSI_KEY = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss\\MSI'

/** The WSL package version the MSI installer records; null for inbox/Store WSL or no addon. */
function readWslPackageVersion(): string | null {
  try {
    const registry = loadWindowsNativeRegistry()
    const entry = Object.entries(registry.getRegistryKey(registry.HK.LM, WSL_MSI_KEY) ?? {}).find(
      ([name]) => name.toLowerCase() === 'version'
    )?.[1]
    return entry?.type === WINDOWS_REG_SZ && typeof entry.value === 'string' ? entry.value : null
  } catch {
    return null
  }
}

/**
 * Windows-drive WSL git repos with a linked worktree whose link is a Linux path (WSL Git made it).
 * File reads only, one folder per such repo; no Git is spawned, so a repo whose `.git` is a file
 * (bare, itself a linked worktree, or unreadable) reads as having none.
 */
export async function countWindowsDriveReposWithWslWorktrees(
  store: WslUsageStore
): Promise<number> {
  let total = 0
  for (const repo of store.getRepos()) {
    const host = parseExecutionHostId(getRepoExecutionHostId(repo))
    if (host && host.kind !== 'local') {
      continue
    }
    const project = classifyLocalWslProject(
      repo,
      { repoId: repo.id },
      resolveLocalWorkspaceRuntime(store, repo, repo.path)
    )
    if (project?.location !== 'windows_drive' || project.kind !== 'git') {
      continue
    }
    // Even this read can start a distro behind the drive; the project counts as on an unknown drive.
    if (!noWslForMappedDrives() && isOnUnknownDrive(repo.path)) {
      continue
    }
    const links = await readWorktreeLinks(join(repo.path, '.git', 'worktrees')).catch(() => [])
    // As Windows Git would read it: a POSIX link, not a `//server/share` one.
    if (links.some(({ link }) => isForeignLink(link, false))) {
      total += 1
    }
  }
  return total
}

async function readWslHostDistros(userDataPath: string): Promise<Map<string, string>> {
  try {
    return new Map(
      (await listEnvironments(userDataPath))
        .filter(isWslHostRuntimeEnvironment)
        .map((environment) => [environment.id, environment.orcadDeployment.distro])
    )
  } catch {
    return new Map()
  }
}

/**
 * Reuse a confirmed running list; otherwise one shared probe, and none when no user distro exists
 * or no Orca project uses WSL: telemetry alone shouldn't run `wsl.exe` (#28167). Null: not probed.
 */
export async function listRunningDistrosForSnapshot(
  registrations: readonly { distro: string }[] | null,
  hasWslProjects: boolean,
  peek: () => readonly string[] | null = peekConfirmedRunningWslDistros,
  probe: () => Promise<string[]> = listConfirmedRunningWslDistros
): Promise<string[] | null> {
  const cached = peek()
  if (cached) {
    return [...cached]
  }
  const userNames = filterUserWslDistros((registrations ?? []).map(({ distro }) => distro))
  if (userNames.length === 0) {
    return []
  }
  return hasWslProjects ? probe() : null
}

export async function gatherWslUsageSnapshotInput(
  store: WslUsageStore,
  userDataPath: string
): Promise<WslUsageSnapshotInput> {
  const gateOpen = wslHostsGateOpen()
  const registrations = await readWslDistroRegistrations()
  const hostDistros = gateOpen ? await readWslHostDistros(userDataPath) : new Map<string, string>()
  const projects = collectWslProjects(
    store,
    gateOpen,
    () => hostDistros,
    getCachedWslDistros()?.[0] ?? null
  )
  let distrosRunningKnown = true
  const userDistros = await listWslHostDistros({
    readRegistrations: async () => registrations,
    readRunning: async () => {
      // Repo projects alone gate the probe, so counting folder workspaces runs no new `wsl.exe`.
      const running = await listRunningDistrosForSnapshot(
        registrations,
        projects.some((project) => !project.folderWorkspace)
      )
      distrosRunningKnown = running !== null
      return { status: 'confirmed', distros: running ?? [] }
    }
  })
  // An unread sidecar may hide a decline, so its records count only once read.
  const orchestrator = currentWslMoveOrchestrator()
  return {
    registeredDistroCount: registrations?.length ?? null,
    distrosRunningKnown,
    // A confirmed read never yields 'unverifiable'; the snapshot's schema keeps its two states.
    userDistros: userDistros.map(({ name, version, state }) => ({
      distro: name,
      version,
      state: state === 'running' ? 'running' : 'stopped'
    })),
    wslPackageVersion: readWslPackageVersion(),
    wslAvailableCached: getCachedWslAvailability(),
    projects,
    unmovableBridgeProjects: countUnmovableBridgeProjects(store),
    windowsDriveReposWithWslWorktrees: await countWindowsDriveReposWithWslWorktrees(store),
    wslHostsGateOpen: gateOpen,
    wslHostsGateState: wslHostsGateState(),
    wslHostsSettingOn: isWslHostsSettingOn(store.getSettings()),
    wslHostsPolicy: wslHostsAppliedPolicyState(),
    wslHostsMovedProjects: wslHostsAppliedMovedProjects(),
    moveRecords: orchestrator?.choicesLoaded ? orchestrator.list() : null,
    autoMoveState: wslMoveAutoMoveState(store.getSettings().telemetry?.installId),
    bridgeOfflineState: wslBridgeOfflineState(),
    bridgeStaysOnReason: wslBridgeStaysOnReason(),
    bridgeHoldReasons: await wslBridgeHoldReasons(),
    bridgeHoldDetails: await wslBridgeHoldDetails(),
    ghFromDefaultDistro: await wasDefaultWslCliUsedLately('gh'),
    glabFromDefaultDistro: await wasDefaultWslCliUsedLately('glab'),
    floatingFolderInDistro: isFloatingFolderInDistro(store),
    servedByOrcaServe: await wasProfileServedByOrcaServe(userDataPath),
    codexAuthDrain: legacyWslAuthDrainOutcomeCounts(),
    unprovenCodexAuth: await countDistrosWithUnprovenLegacyAuth(registrations),
    moveState: await gatherWslUsageMoveState(
      store,
      userDataPath,
      orchestrator?.choicesLoaded ? orchestrator.list() : []
    )
  }
}

async function readLastSentAt(file: string): Promise<number | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    const value =
      parsed && typeof parsed === 'object' && 'lastSentAt' in parsed ? parsed.lastSentAt : null
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

export type WslUsageReporterDeps = {
  now?: () => number
  platform?: NodeJS.Platform
  telemetryEnabled?: () => boolean
  gather?: () => Promise<WslUsageSnapshotInput>
}

export class WslUsageReporter {
  private lastSentAt: number | null | undefined
  private running = false
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly stampFile: string

  constructor(
    private readonly store: WslUsageStore,
    private readonly userDataPath: string,
    private readonly deps: WslUsageReporterDeps = {}
  ) {
    this.stampFile = join(userDataPath, STAMP_FILE)
  }

  start(): void {
    if ((this.deps.platform ?? process.platform) !== 'win32' || this.timer) {
      return
    }
    void this.reportIfDue()
    this.timer = setInterval(() => void this.reportIfDue(), RECHECK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Returns whether a snapshot was sent. Never throws. */
  async reportIfDue(): Promise<boolean> {
    if ((this.deps.platform ?? process.platform) !== 'win32' || this.running) {
      return false
    }
    // Gate before gathering so opted-out installs pay no registry/wsl.exe read.
    if (!(this.deps.telemetryEnabled ?? isTelemetryEnabled)()) {
      return false
    }
    this.running = true
    try {
      const now = (this.deps.now ?? Date.now)()
      if (this.lastSentAt === undefined) {
        this.lastSentAt = await readLastSentAt(this.stampFile)
      }
      // A stamp from the future (clock moved back) counts as due rather than blocking for months.
      const elapsed = this.lastSentAt === null ? Infinity : now - this.lastSentAt
      if (elapsed >= 0 && elapsed < WSL_USAGE_SNAPSHOT_INTERVAL_MS) {
        return false
      }
      if (this.deps.telemetryEnabled?.() === false) {
        return false
      }
      // Stamp attempts before gathering so failed/dropped sends do not repeat the cost hourly.
      this.lastSentAt = now
      await writeFile(this.stampFile, JSON.stringify({ lastSentAt: now })).catch(() => {})
      if (this.deps.telemetryEnabled?.() === false) {
        return false
      }
      const input = await (
        this.deps.gather ?? (() => gatherWslUsageSnapshotInput(this.store, this.userDataPath))
      )()
      return (
        this.deps.telemetryEnabled?.() !== false &&
        track('wsl_usage_snapshot', buildWslUsageSnapshot(input))
      )
    } catch (error) {
      console.warn('[telemetry] wsl usage snapshot failed:', error)
      return false
    } finally {
      this.running = false
    }
  }
}
