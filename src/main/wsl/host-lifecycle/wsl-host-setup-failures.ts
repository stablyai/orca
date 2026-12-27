/**
 * Distros whose WSL host last failed to set up or to take their move, kept across launches. While
 * one still has bridge projects the bridge stays online: offline, they would have no files, no Git
 * and no way to move.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { sshFailureChain } from '../../managed-server/install/orcad-remote-context'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { readSettledConfirmedRunningWslDistros } from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { readWslDistroRegistrations } from '../discovery/wsl-distro-registry-id'
import { WslDistroVersion1Error } from '../discovery/wsl-distro-unsupported'
import { wslHostAddFailureReason } from './wsl-host-failure-note'
import { wslHostFailureReason } from './wsl-host-failure-reason'
import { bridgeDistroOf, wslBridgeOffline, type WslBridgeOfflineRoot } from './wsl-bridge-offline'
import { holdWslBridgeOnlineForSetup } from './wsl-bridge-offline-rollout'

const FILE_NAME = 'wsl-host-setup-failures.json'

/** Add refusals before any connect. Not WSL 1: its projects are offered the conversion instead. */
const LASTING_REFUSALS: ReadonlySet<string> = new Set([
  'unsupported-distro',
  'ssh-managed',
  'server-files-missing'
])

/** Stopped, ended, switched off, or a server is there and may answer later: no failed setup. */
const NEVER_HOLDS: ReadonlySet<WslHostFailureReason> = new Set([
  'distro_stopped',
  'distro_missing',
  'interrupted',
  'contact_lost',
  'wsl_not_ready',
  'install_locked',
  'switched_off',
  'no_host',
  'not_connected',
  'no_answer',
  'destination_changed',
  'update_waiting'
])

/** Why Orca's own move of a distro doesn't get through. */
export type WslMoveStoppedReason =
  | 'manifest_too_large'
  | 'host_update_required'
  | 'export_incomplete'
  | 'attempts_exhausted'
  | 'path_conflict'
  | 'stuck'
  /** Never parks, but its waits reached their longest step. */
  | 'keeps_failing'

/** Why the host can't take its projects; a reason only a newer build knows holds as well. */
type WslHostSetupFailure = { at: number; reason: WslHostFailureReason | WslMoveStoppedReason }

/** Kept beside a distro's setup failure: a host that comes up settles only that one. */
const MOVE_PREFIX = 'move:'
const moveKey = (distro: string): string => `${MOVE_PREFIX}${wslDistroHolderKey(distro)}`

export type WslHostSetupAttempt = {
  /** An Add: no host is saved yet, even if its server came up. */
  adding?: boolean
  /** False once the user turned hosts off, removed this one or has it connected after all. */
  stillWanted?: () => boolean | Promise<boolean>
}

class WslHostSetupFailures {
  private readonly path: string
  private failed = new Map<string, unknown>()
  /** Hosts that came up this run: losing the connection later is no failed setup. */
  private readonly cameUp = new Set<string>()
  /** Which distros failed is unknown: online is the safe side. */
  private unreadable = false
  private readonly latest = new Map<string, object>()
  private writing: Promise<void> = Promise.resolve()
  private readonly loaded: Promise<void>

  constructor(
    userDataPath: string,
    private readonly projectRoots: () => readonly WslBridgeOfflineRoot[]
  ) {
    this.path = join(userDataPath, FILE_NAME)
    this.loaded = this.load()
  }

  async holdBridge(): Promise<boolean> {
    await this.loaded
    if (this.unreadable) {
      return true
    }
    const keys = new Set([...this.failed.keys()].map((key) => key.replace(MOVE_PREFIX, '')))
    return this.haveBridgeProjects(keys) && this.haveBridgeProjects(await onlyRegistered(keys))
  }

  async noteFailed(
    distro: string,
    reason: WslHostFailureReason,
    adding: boolean,
    counts: () => Promise<boolean>
  ): Promise<void> {
    const key = wslDistroHolderKey(distro)
    if (!adding && this.cameUp.has(key)) {
      return
    }
    const isLatest = this.begin(key)
    // Asked before any wait: a failed Add lets go of its distro next.
    const [counted] = await Promise.all([counts(), this.loaded])
    if (!counted || !isLatest()) {
      return
    }
    await this.keep(key, distro, reason)
  }

  async noteMoveStopped(distro: string, reason: WslMoveStoppedReason): Promise<void> {
    await this.loaded
    const key = moveKey(distro)
    const known = this.failed.get(key)
    // Told again with every change to any distro's move: only news is written.
    if (!isPlainRecord(known) || known.reason !== reason) {
      await this.keep(key, distro, reason)
    }
  }

  async noteMoved(distro: string): Promise<void> {
    await this.loaded
    if (this.failed.delete(moveKey(distro))) {
      await this.save()
    }
  }

  private keep(key: string, distro: string, reason: WslHostSetupFailure['reason']): Promise<void> {
    const failure: WslHostSetupFailure = { at: Date.now(), reason }
    this.failed.set(key, failure)
    if (wslBridgeOffline() && this.haveBridgeProjects(new Set([wslDistroHolderKey(distro)]))) {
      holdWslBridgeOnlineForSetup()
    }
    return this.save()
  }

  async noteSetUp(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    this.cameUp.add(key)
    const isLatest = this.begin(key)
    await this.loaded
    if (isLatest() && (this.failed.delete(key) || this.unreadable)) {
      await this.save()
    }
  }

  /** A newer result for the distro replaces one still being checked. */
  private begin(key: string): () => boolean {
    const mine = {}
    this.latest.set(key, mine)
    return () => this.latest.get(key) === mine
  }

  private haveBridgeProjects(keys: ReadonlySet<string>): boolean {
    if (keys.size === 0) {
      return false
    }
    try {
      return this.projectRoots().some((root) => {
        // No move takes a Windows drive or a drive project's worktree, whatever the host does.
        const bridge = typeof root === 'string' ? bridgeDistroOf(root) : null
        return bridge !== null && !bridge.drive && keys.has(wslDistroHolderKey(bridge.distro))
      })
    } catch (error) {
      console.warn('[wsl-hosts] Could not read the projects of a failed WSL host:', error)
      return true
    }
  }

  private save(): Promise<void> {
    this.unreadable = false
    this.writing = this.writing.then(async () => {
      try {
        const text = JSON.stringify(Object.fromEntries(this.failed))
        await writeFileDurable(durableWriteTempPath(this.path), this.path, text, 0o600)
      } catch (error) {
        console.warn('[wsl-hosts] Could not save which WSL hosts failed to set up:', error)
      }
    })
    return this.writing
  }

  private async load(): Promise<void> {
    try {
      const saved: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      if (!isPlainRecord(saved)) {
        throw new Error('not a record')
      }
      this.failed = new Map(Object.entries(saved))
    } catch (error) {
      this.unreadable = !isDefinitiveAbsence(error)
      if (this.unreadable) {
        console.warn('[wsl-hosts] Could not read which WSL hosts failed to set up:', error)
      }
    }
  }
}

/** Set by desktop main's launch on Windows, the one process whose bridge goes offline. */
let failures: WslHostSetupFailures | null = null

/** Resolves to whether a host that failed before still has bridge projects; touches no distro. */
export function loadWslHostSetupFailures(
  userDataPath: string,
  projectRoots: () => readonly WslBridgeOfflineRoot[]
): () => Promise<boolean> {
  const loading = new WslHostSetupFailures(userDataPath, projectRoots)
  failures = loading
  return () => loading.holdBridge()
}

/** An uninstalled distro's projects don't work online either. Reads the registry only. */
async function onlyRegistered(keys: ReadonlySet<string>): Promise<ReadonlySet<string>> {
  const registered = await readWslDistroRegistrations().catch(() => null)
  const names = registered && new Set(registered.map(({ distro }) => wslDistroHolderKey(distro)))
  return names ? new Set([...keys].filter((key) => names.has(key))) : keys
}

/** Only a distro confirmed running failed anything: else it was stopped, or WSL hangs. Starts none. */
async function confirmedRunning(distro: string): Promise<boolean> {
  const read = await readSettledConfirmedRunningWslDistros(distro, performance.now()).catch(
    () => null
  )
  const key = wslDistroHolderKey(distro)
  return (
    read?.status === 'confirmed' && read.distros.some((name) => wslDistroHolderKey(name) === key)
  )
}

export async function noteWslHostSetUp(distro: string): Promise<void> {
  await failures?.noteSetUp(distro)
}

/** Orca stopped trying this distro's move, though its host is up. */
export async function noteWslMoveStopped(
  distro: string,
  reason: WslMoveStoppedReason
): Promise<void> {
  await failures?.noteMoveStopped(distro, reason)
}

export async function noteWslMoveFinished(distro: string): Promise<void> {
  await failures?.noteMoved(distro)
}

/** A connect's or an Add's final error, after its own second tries. */
export async function noteWslHostSetupError(
  distro: string,
  error: unknown,
  { adding = false, stillWanted = () => true }: WslHostSetupAttempt
): Promise<void> {
  const reason = wslHostFailureReason(error)
  const wsl1 = sshFailureChain(error).some((node) => node instanceof WslDistroVersion1Error)
  if (wsl1 || NEVER_HOLDS.has(reason)) {
    return
  }
  await failures?.noteFailed(distro, reason, adding, async () => {
    const [wanted, running] = await Promise.all([stillWanted(), confirmedRunning(distro)])
    return wanted && running
  })
}

/** An Add refused before it connected; a failed connect is heard as its error. */
export function noteWslHostAddResult(distro: string, result: WslHostAddResult): WslHostAddResult {
  if (!result.ok && LASTING_REFUSALS.has(result.kind)) {
    const reason = wslHostAddFailureReason(result)
    const key = wslDistroHolderKey(distro)
    void failures?.noteFailed(
      distro,
      reason,
      true,
      async () => (await onlyRegistered(new Set([key]))).size > 0
    )
  }
  return result
}
