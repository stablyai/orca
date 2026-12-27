/**
 * Distros whose WSL host last failed to set up, kept across launches. While one still has bridge
 * projects the bridge stays online: offline, they would have no files, no Git and no way to move.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { readSettledConfirmedRunningWslDistros } from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslOrcadConnectionStatus } from '../orcad/wsl-orcad-connection-status'
import { bridgeDistroOf, wslBridgeOffline, type WslBridgeOfflineRoot } from './wsl-bridge-offline'
import { holdWslBridgeOnlineForSetup } from './wsl-bridge-offline-rollout'

const FILE_NAME = 'wsl-host-setup-failures.json'

/** Add refusals that stand whether or not the distro runs. */
const LASTING_REFUSALS: ReadonlySet<string> = new Set([
  'unsupported-wsl1',
  'unsupported-distro',
  'ssh-managed',
  'server-files-missing'
])

class WslHostSetupFailures {
  private readonly path: string
  private failedAt = new Map<string, number>()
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
    return this.unreadable || this.haveBridgeProjects(new Set(this.failedAt.keys()))
  }

  async noteFailed(distro: string, counts: () => Promise<boolean>): Promise<void> {
    const key = wslDistroHolderKey(distro)
    const isLatest = this.begin(key)
    // Asked before any wait: a failed Add is over by the time one ends.
    const [counted] = await Promise.all([counts(), this.loaded])
    if (!counted || !isLatest()) {
      return
    }
    this.failedAt.set(key, Date.now())
    if (wslBridgeOffline() && this.haveBridgeProjects(new Set([key]))) {
      holdWslBridgeOnlineForSetup()
    }
    await this.save()
  }

  async noteSetUp(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    const isLatest = this.begin(key)
    await this.loaded
    if (isLatest() && (this.failedAt.delete(key) || this.unreadable)) {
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
        const bridge = bridgeDistroOf(typeof root === 'string' ? root : root.path)
        return bridge !== null && keys.has(wslDistroHolderKey(bridge.distro))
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
        const text = JSON.stringify(Object.fromEntries(this.failedAt))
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
      this.failedAt = new Map(Object.entries(saved).map(([key, at]) => [key, Number(at) || 0]))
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

/** A distro that isn't running failed nothing: it was stopped. The read starts none. */
async function mayRun(distro: string): Promise<boolean> {
  const read = await readSettledConfirmedRunningWslDistros(distro, performance.now()).catch(
    () => null
  )
  const key = wslDistroHolderKey(distro)
  return (
    read?.status !== 'confirmed' || read.distros.some((name) => wslDistroHolderKey(name) === key)
  )
}

/** `isWanted`: false once the user removes the host, whose failed connects then say nothing. */
export async function noteWslHostSetupStatus(
  distro: string,
  status: WslOrcadConnectionStatus,
  isWanted: () => Promise<boolean>
): Promise<void> {
  if (status.state === 'ready') {
    await failures?.noteSetUp(distro)
  } else if (status.state === 'failed') {
    await failures?.noteFailed(distro, async () => (await isWanted()) && (await mayRun(distro)))
  }
}

/** An Add whose connect failed was already heard as a status; this hears those refused before one. */
export function noteWslHostAddResult(distro: string, result: WslHostAddResult): WslHostAddResult {
  if (!result.ok && LASTING_REFUSALS.has(result.kind)) {
    noteWslHostSetupFailed(distro)
  }
  return result
}

export function noteWslHostSetupFailed(distro: string): void {
  void failures?.noteFailed(distro, async () => true)
}
