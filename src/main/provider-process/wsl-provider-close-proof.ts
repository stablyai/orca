import { createHash } from 'node:crypto'
import { release } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { openDirectory } from '../../shared/open-directory'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'
import { readOrcadProcessIncarnationAsync } from '../orcad/instance-lock/orcad-process-start-time'
import { isWslGuestProcessAsync } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { providerOwnershipDirectory } from './provider-ownership-journal'
import type { ObserveProviderWorkloadExit } from './provider-workload-exit'
import {
  MAX_PROOF_BYTES,
  publishWslProviderCloseReceipt,
  readReceipt,
  removeDurableReceipt,
  removeReceipt,
  reuseWslProviderCloseReceipt,
  syncReceiptDirectory,
  validateReceiptDirectory,
  type PublishedWslProviderCloseReceipt
} from './wsl-provider-close-receipt'

type DirectWorkload = {
  sessionId: string
  fence: number
  generation: string | null
  runtimeId: string
  owner: AgentSessionProcessIdentity
}

export type PrepareWslProviderClose = (
  owner: AgentSessionProcessIdentity,
  child: { fence: number; generation: string | null },
  stillOwns: () => boolean
) => Promise<ProviderCloseProof>

type ProviderCloseProof = {
  observe: ObserveProviderWorkloadExit
  settle: () => Promise<void>
}

type ActiveClose = {
  observers: Set<() => boolean>
  receipt: PublishedWslProviderCloseReceipt
}

const RECEIPT_NAME = /^[a-f0-9]{64}\.json$/
const DISTRO_INSTANCE = /^[a-f0-9-]{36}:\d+$/i
const publicationQueue = new Map<string, Promise<void>>()

/** An explicit WSL close outlives the writer lease if its descendants still lack exit proof. */
export class WslProviderCloseProofs {
  private readonly active = new Map<string, ActiveClose>()
  private readonly pendingDirectory: string
  private readonly censusDirectoriesToSync = new Set<string>()
  private readonly censusRetired = new Map<string, ActiveClose>()
  private pendingScan: Promise<boolean> | undefined

  constructor(
    private readonly directory: string,
    private readonly distroInstance: () => string | null
  ) {
    // An independent journal entry survives loss of the auxiliary receipt directory.
    this.pendingDirectory = `${directory}-pending`
  }

  async begin(workload: DirectWorkload, current: () => boolean): Promise<ProviderCloseProof> {
    const distro = this.distroInstance()
    if (!distro || !DISTRO_INSTANCE.test(distro) || !current()) {
      throw new Error('WSL direct provider close identity is unavailable')
    }
    const body = JSON.stringify({ distro, ...workload })
    if (Buffer.byteLength(body) > MAX_PROOF_BYTES) {
      throw new Error('WSL direct provider close identity exceeds its size limit')
    }
    const name = `${createHash('sha256').update(body).digest('hex')}.json`
    return this.serialize(name, async () => {
      const requireCurrent = () => {
        if (!current()) {
          throw new Error('WSL direct provider close was superseded')
        }
      }
      requireCurrent()
      const files = {
        name,
        body,
        directory: this.directory,
        pendingDirectory: this.pendingDirectory
      }
      let active = this.active.get(name)
      if (active) {
        await reuseWslProviderCloseReceipt(files, active.receipt, requireCurrent)
        requireCurrent()
      } else {
        const receipt = await publishWslProviderCloseReceipt(files, requireCurrent)
        active = { observers: new Set(), receipt }
        this.active.set(name, active)
      }
      const { observers } = active
      const publishingClose = () => false
      observers.add(publishingClose)
      return {
        observe: (proven) => {
          observers.add(proven)
          observers.delete(publishingClose)
        },
        settle: async () => {
          await this.serialize(name, async () => {
            observers.delete(publishingClose)
            await this.retireProvenClose(name)
          })
        }
      }
    })
  }

  async hasPending(): Promise<boolean> {
    const scan = (this.pendingScan ??= this.scanPending().finally(() => {
      this.pendingScan = undefined
    }))
    return (await scan) || this.active.size > 0
  }

  private async scanPending(): Promise<boolean> {
    const distro = this.distroInstance()
    const pending =
      (await this.hasPendingIn(this.pendingDirectory, distro)) ||
      (await this.hasPendingIn(this.directory, distro))
    const flushes = await Promise.allSettled(
      [...this.censusDirectoriesToSync].map(async (directory) => {
        await syncReceiptDirectory(directory)
        this.censusDirectoriesToSync.delete(directory)
      })
    )
    if (flushes.some((flush) => flush.status === 'rejected')) {
      return true
    }
    for (const [name, retired] of this.censusRetired) {
      if (this.active.get(name) === retired) {
        this.active.delete(name)
      }
    }
    this.censusRetired.clear()
    return pending
  }

  private async hasPendingIn(directory: string, distro: string | null): Promise<boolean> {
    try {
      await validateReceiptDirectory(directory)
      for await (const entry of await openDirectory(directory)) {
        if (!RECEIPT_NAME.test(entry.name)) {
          continue
        }
        if (!entry.isFile() || !distro) {
          return true
        }
        const pending = await this.serialize(entry.name, async () => {
          const receipt = await readReceipt(join(directory, entry.name))
          if (!receipt) {
            return false
          }
          const { buffer } = receipt
          const proofDistro: unknown = JSON.parse(buffer.toString('utf8')).distro
          if (
            typeof proofDistro !== 'string' ||
            !DISTRO_INSTANCE.test(proofDistro) ||
            `${createHash('sha256').update(buffer).digest('hex')}.json` !== entry.name
          ) {
            return true
          }
          const active = this.active.get(entry.name)
          if (proofDistro === distro && !closeProven(active)) {
            return true
          }
          await this.retireInCensus(entry.name, active)
          return false
        })
        if (pending) {
          return true
        }
      }
      return false
    } catch (error) {
      return !hasErrorCode(error, 'ENOENT')
    }
  }

  private serialize<T>(name: string, operation: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(
      publicationQueue,
      join(this.pendingDirectory, name),
      operation
    )
  }

  private async retireProvenClose(name: string): Promise<void> {
    if (!closeProven(this.active.get(name))) {
      return
    }
    await removeDurableReceipt(this.directory, name)
    await removeDurableReceipt(this.pendingDirectory, name)
    this.active.delete(name)
  }

  private async retireInCensus(name: string, active: ActiveClose | undefined): Promise<void> {
    for (const directory of [this.directory, this.pendingDirectory]) {
      if (await removeReceipt(directory, name)) {
        this.censusDirectoriesToSync.add(directory)
      }
    }
    if (active) {
      this.censusRetired.set(name, active)
    }
  }
}

function closeProven(active: ActiveClose | undefined): boolean {
  const observers = active?.observers
  return Boolean(observers?.size && [...observers].every((prove) => prove()))
}

let localProofs: Promise<WslProviderCloseProofs | null> | undefined

export function wslProviderCloseProofs(): Promise<WslProviderCloseProofs | null> {
  return (localProofs ??= openLocalWslCloseProofs())
}

async function openLocalWslCloseProofs(): Promise<WslProviderCloseProofs | null> {
  // A server launched over SSH in the same guest has to see the same evidence.
  if (
    process.platform !== 'linux' ||
    !((await isWslGuestProcessAsync()) || /microsoft|wsl/i.test(release()))
  ) {
    return null
  }
  const init = await readOrcadProcessIncarnationAsync(1)
  const distro = init && `${init.bootId}:${init.linuxStartTicks}`
  return new WslProviderCloseProofs(join(providerOwnershipDirectory(), 'wsl-close'), () => distro)
}
