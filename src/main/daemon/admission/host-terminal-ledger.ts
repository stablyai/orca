import { hash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { renameFileWithWindowsRetry } from '../../../shared/file-write/windows-retry-file-operations'
import { isProcessAlive } from '../endpoint/identity/daemon-process-inspection'
import {
  ensureOwnedPrivateDir,
  SHORT_DAEMON_SOCKET_DIR_PREFIX
} from '../endpoint/publication/daemon-socket-endpoint-path'
import {
  parseHostTerminalLedgerEntry,
  sameHostTerminalShare,
  type HostTerminalLedgerEntry,
  type HostTerminalShare
} from './host-terminal-ledger-entry'
import {
  NO_OTHER_AUTOMATIC_WORK,
  recentAutomaticAdmits,
  type OtherAutomaticWork
} from '../../../shared/terminal/pty/admission/host-automatic-work-budget'
import { errorMessage } from '../../../shared/errors/error-message'

// Leave roughly half the default macOS PTY limit for other terminals and agent-owned PTYs.
export const DEFAULT_MAX_HOST_TERMINALS = 256
const MAX_HOST_TERMINALS_ENV_VAR = 'ORCA_DAEMON_MAX_HOST_TERMINALS'
const MAX_OVERRIDE_TERMINALS = 4096

const REFRESH_INTERVAL_MS = 60_000
// Expire stale shares so stopped refreshers cannot block terminals indefinitely.
const STALE_AFTER_MS = 5 * 60_000

export function resolveMaxHostTerminals(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[MAX_HOST_TERMINALS_ENV_VAR]?.trim()
  if (!raw || !/^\d+$/.test(raw)) {
    return DEFAULT_MAX_HOST_TERMINALS
  }
  const parsed = Number(raw)
  return parsed >= 1 && parsed <= MAX_OVERRIDE_TERMINALS ? parsed : DEFAULT_MAX_HOST_TERMINALS
}

/** Share counts across this user's profiles on this machine. */
export function defaultHostTerminalLedgerDir(
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.()
): string | null {
  if (platform === 'win32') {
    return join(tmpdir(), 'orca-daemon-host-terminals')
  }
  // Network-mounted home directories can span hosts; the ledger must stay machine-local.
  return uid === undefined
    ? null
    : posix.join(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}`, 'terminals')
}

function ensureLedgerDir(dir: string, platform: NodeJS.Platform = process.platform): void {
  const uid = process.getuid?.()
  if (platform === 'win32' || uid === undefined) {
    mkdirSync(dir, { recursive: true })
    return
  }
  // Refuse directories planted at this predictable path.
  ensureOwnedPrivateDir(posix.dirname(dir), uid)
  ensureOwnedPrivateDir(dir, uid)
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    // A leftover entry is ignored once its owner is gone.
  }
}

type HostTerminalLedgerOptions = {
  /** Null keeps the cap to this daemon's own terminals. */
  dir: string | null
  maxTerminals: number
  pid?: number
  now?: () => number
  isProcessAlive?: (pid: number) => boolean
  createDir?: (dir: string) => void
  log: (event: string, details: Record<string, unknown>) => void
}

export type OtherDaemonsShare = { terminals: number; automatic: OtherAutomaticWork }

const NO_OTHER_DAEMONS: OtherDaemonsShare = { terminals: 0, automatic: NO_OTHER_AUTOMATIC_WORK }

/** Publish reservations before reading other daemons; unreadable shares leave only the local cap enforced. */
export class HostTerminalLedger {
  private static readonly local = new Map<string, HostTerminalLedger>()
  private frozen = false
  private readonly pid: number
  private readonly now: () => number
  private readonly isAlive: (pid: number) => boolean
  private dirReady = false
  private dirRetryAt = 0
  private published: HostTerminalShare | null = null
  private publishPending = false
  private refreshTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly options: HostTerminalLedgerOptions) {
    this.pid = options.pid ?? process.pid
    this.now = options.now ?? Date.now
    this.isAlive = options.isProcessAlive ?? isProcessAlive
  }

  // A prepared source cannot spawn. Keep its last share visible until claim or rollback.
  static setHandover(dir: string | undefined, id?: string): void {
    const ledger = dir && this.local.get(dir)
    if (ledger && ledger.published && (id || ledger.frozen)) {
      ledger.frozen = false
      ledger.write(ledger.published, false, id && hash('sha256', id))
      ledger.frozen = !!id
    }
  }

  static consume(dir: string | undefined, pid: unknown, id: string): void {
    if (dir && typeof pid === 'number' && Number.isSafeInteger(pid) && id) {
      this.local.get(dir)?.readOthers({ pid, key: hash('sha256', id) })
    }
  }

  get maxTerminals(): number {
    return this.options.maxTerminals
  }

  /** `own` excludes the terminal being reserved; on false its previous share is restored. */
  tryReserve(own: HostTerminalShare, maximum = this.options.maxTerminals): boolean {
    if (own.terminals + 1 > maximum) {
      return false
    }
    this.write({ ...own, terminals: own.terminals + 1 })
    if (own.terminals + 1 + this.readOthers().terminals <= maximum) {
      return true
    }
    this.write(own)
    return false
  }

  publish(own: HostTerminalShare): void {
    if (this.published === null || !sameHostTerminalShare(own, this.published)) {
      this.write(own)
    }
  }

  start(): void {
    if (this.refreshTimer || this.options.dir === null) {
      return
    }
    if (this.pid === process.pid) {
      HostTerminalLedger.local.set(this.options.dir, this)
    }
    this.refreshTimer = setInterval(() => {
      if (this.published !== null && (this.published.terminals > 0 || this.publishPending)) {
        this.write(this.published)
      }
    }, REFRESH_INTERVAL_MS)
    this.refreshTimer.unref?.()
  }

  close(): void {
    if (this.options.dir && HostTerminalLedger.local.get(this.options.dir) === this) {
      HostTerminalLedger.local.delete(this.options.dir)
    }
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
    const path = this.entryPath()
    if (path) {
      removeQuietly(path)
    }
    this.published = null
  }

  private entryPath(): string | null {
    return this.options.dir === null ? null : join(this.options.dir, `${this.pid}.json`)
  }

  private usableDir(): string | null {
    const dir = this.options.dir
    if (dir === null || this.now() < this.dirRetryAt) {
      return null
    }
    if (!this.dirReady) {
      try {
        ;(this.options.createDir ?? ensureLedgerDir)(dir)
        this.dirReady = true
        this.dirRetryAt = 0
      } catch (error) {
        this.dirRetryAt = this.now() + REFRESH_INTERVAL_MS
        this.options.log('host-terminal-ledger-unavailable', {
          error: errorMessage(error)
        })
        return null
      }
    }
    return dir
  }

  private write(share: HostTerminalShare, retried = false, handoverId?: string): void {
    this.published = share
    if (this.frozen) {
      return
    }
    const dir = this.usableDir()
    if (dir === null) {
      this.publishPending = this.options.dir !== null
      return
    }
    const path = join(dir, `${this.pid}.json`)
    const entry: HostTerminalLedgerEntry = {
      schemaVersion: 1,
      pid: this.pid,
      updatedAt: this.now(),
      ...share,
      ...(handoverId ? { handoverId } : {}),
      automaticAdmits: recentAutomaticAdmits(share.automaticAdmits, this.now())
    }
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify(entry), { mode: 0o600 })
      renameFileWithWindowsRetry(`${path}.tmp`, path)
      this.publishPending = false
    } catch (error) {
      this.publishPending = true
      // Temporary-directory cleaners can remove this path while the daemon runs.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT' && !retried) {
        this.dirReady = false
        this.write(share, true, handoverId)
      }
      // Otherwise others undercount this daemon; its own cap still holds.
    }
  }

  readOthers(claim?: { pid: number; key: string }): OtherDaemonsShare {
    return this.readShares(false, claim) ?? NO_OTHER_DAEMONS
  }

  /** Status must distinguish an unreadable share from zero occupancy. */
  readOthersForStatus(): OtherDaemonsShare | null {
    return this.readShares(true)
  }

  private readShares(requireComplete: boolean, claim?: { pid: number; key: string }): OtherDaemonsShare | null {
    const dir = this.usableDir()
    if (dir === null) {
      return null
    }
    let names: string[]
    try {
      names = claim ? [`${claim.pid}.json`] : readdirSync(dir)
    } catch {
      return null
    }
    const now = this.now()
    const admits: number[] = []
    const total = { terminals: 0, automatic: { inFlight: 0, live: 0, admits } }
    for (const name of names) {
      const match = /^(\d+)\.json$/.exec(name)
      if (!match || (!claim && Number(match[1]) === this.pid)) {
        continue
      }
      let entry: HostTerminalLedgerEntry | null
      try {
        const raw = readFileSync(join(dir, name), 'utf8')
        if (claim) {
          const row: unknown = JSON.parse(raw)
          const key = row && typeof row === 'object' && 'handoverId' in row && row.handoverId
          if (key !== claim.key) {
            continue
          }
        }
        entry = parseHostTerminalLedgerEntry(raw)
      } catch (error) {
        // A service can remove its own entry after the directory was listed.
        if (
          requireComplete &&
          !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
        ) {
          return null
        }
        continue
      }
      if (!entry || entry.pid !== Number(match[1])) {
        if (requireComplete) {
          return null
        }
        continue
      }
      if (claim || !this.isAlive(entry.pid)) {
        removeQuietly(join(dir, name))
        continue
      }
      if (now - entry.updatedAt > STALE_AFTER_MS) {
        continue
      }
      total.terminals += entry.terminals
      total.automatic.inFlight += entry.automaticInFlight
      total.automatic.live += entry.automaticLive
      admits.push(...recentAutomaticAdmits(entry.automaticAdmits, now))
    }
    return total
  }
}
