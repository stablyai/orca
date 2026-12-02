import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { readNodeFileHandleWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { openDirectory } from '../../shared/open-directory'
import {
  bestEffortFsyncDirectory,
  stageSecurePosixFile
} from '../../shared/secure-storage/secure-file-async-write'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'
import { readOrcadProcessIncarnationAsync } from '../orcad/instance-lock/orcad-process-start-time'
import { isWslGuestProcessAsync } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { providerOwnershipDirectory } from './provider-ownership-journal'
import type { ObserveProviderWorkloadExit } from './provider-workload-exit'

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

const MAX_PROOF_BYTES = 4096
const RECEIPT_NAME = /^[a-f0-9]{64}\.json$/
const DISTRO_INSTANCE = /^[a-f0-9-]{36}:\d+$/i
const publicationQueue = new Map<string, Promise<void>>()

/** An explicit WSL close outlives the writer lease if its descendants still lack exit proof. */
export class WslProviderCloseProofs {
  private readonly active = new Map<string, Set<() => boolean>>()
  private readonly pendingDirectory: string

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
      const createdRoot = await mkdir(dirname(this.directory), { recursive: true, mode: 0o700 })
      await validateReceiptDirectory(dirname(this.directory))
      await ensureReceiptDirectory(this.pendingDirectory)
      await ensureReceiptDirectory(this.directory)
      const pendingPath = join(this.pendingDirectory, name)
      const receiptPath = join(this.directory, name)
      const draft = await stageSecurePosixFile(pendingPath, body, true)
      let pendingCreated = false
      let receiptCreated = false
      try {
        requireCurrent()
        pendingCreated = await publishReceipt(draft, pendingPath, body)
        requireCurrent()
        receiptCreated = await publishReceipt(pendingPath, receiptPath, body)
        await unlinkReceipt(draft)
        await Promise.all([
          bestEffortFsyncDirectory(this.directory),
          bestEffortFsyncDirectory(this.pendingDirectory),
          bestEffortFsyncDirectory(dirname(this.directory)),
          createdRoot && bestEffortFsyncDirectory(dirname(createdRoot))
        ])
        if ((await readReceipt(pendingPath))?.toString('utf8') !== body) {
          throw new Error('WSL direct provider close publication was lost')
        }
        requireCurrent()
      } catch (error) {
        await unlinkReceipt(draft)
        if (receiptCreated) {
          await removeReceipt(this.directory, name, body)
        }
        if (pendingCreated) {
          await removeReceipt(this.pendingDirectory, name, body)
        }
        throw error
      }
      const owners = this.active.get(name) ?? new Set<() => boolean>()
      this.active.set(name, owners)
      const publishingClose = () => false
      owners.add(publishingClose)
      return {
        observe: (proven) => {
          owners.add(proven)
          owners.delete(publishingClose)
        },
        settle: async () => {
          await this.serialize(name, async () => {
            owners.delete(publishingClose)
            await this.recheck(name)
          })
        }
      }
    })
  }

  async hasPending(): Promise<boolean> {
    const distro = this.distroInstance()
    return (
      (await this.hasPendingIn(this.pendingDirectory, distro)) ||
      (await this.hasPendingIn(this.directory, distro)) ||
      this.active.size > 0
    )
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
          const buffer = await readReceipt(join(directory, entry.name))
          if (!buffer) {
            return false
          }
          const proofDistro: unknown = JSON.parse(buffer.toString('utf8')).distro
          if (
            typeof proofDistro !== 'string' ||
            !DISTRO_INSTANCE.test(proofDistro) ||
            `${createHash('sha256').update(buffer).digest('hex')}.json` !== entry.name
          ) {
            return true
          }
          if (proofDistro !== distro) {
            await this.retire(entry.name)
            return false
          }
          return !(await this.recheck(entry.name))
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

  private async recheck(name: string): Promise<boolean> {
    const owners = this.active.get(name)
    if (!owners?.size || ![...owners].every((proven) => proven())) {
      return false
    }
    await this.retire(name)
    return true
  }

  private async retire(name: string): Promise<void> {
    await removeReceipt(this.directory, name)
    await removeReceipt(this.pendingDirectory, name)
    this.active.delete(name)
  }
}

async function ensureReceiptDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await validateReceiptDirectory(directory)
}

async function validateReceiptDirectory(directory: string): Promise<void> {
  const stats = await lstat(directory)
  if (!stats.isDirectory() || (stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
    throw new Error('WSL direct provider close directory is not private')
  }
}

async function readReceipt(path: string): Promise<Buffer | null> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((error: unknown) => {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw error
    }
    return null
  })
  if (!handle) {
    return null
  }
  try {
    const { buffer, stats } = await readNodeFileHandleWithinLimit(handle, MAX_PROOF_BYTES, {
      regularFileOnly: true
    })
    if ((stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
      throw new Error('WSL direct provider close receipt is not private')
    }
    return buffer
  } finally {
    await handle.close()
  }
}

async function publishReceipt(source: string, target: string, body: string): Promise<boolean> {
  try {
    // The existing claim belongs to its original close. Both names can share one durable inode.
    await link(source, target)
    return true
  } catch (error) {
    if (!hasErrorCode(error, 'EEXIST') || (await readReceipt(target))?.toString('utf8') !== body) {
      throw error
    }
    return false
  }
}

async function unlinkReceipt(path: string): Promise<void> {
  await unlink(path).catch(ignoreMissing)
}

async function removeReceipt(
  directory: string,
  name: string,
  expectedBody?: string
): Promise<void> {
  try {
    await validateReceiptDirectory(directory)
    const path = join(directory, name)
    if (
      expectedBody !== undefined &&
      (await readReceipt(path))?.toString('utf8') !== expectedBody
    ) {
      return
    }
    await unlinkReceipt(path)
    await bestEffortFsyncDirectory(directory)
  } catch (error) {
    ignoreMissing(error)
  }
}

function ignoreMissing(error: unknown): void {
  if (!hasErrorCode(error, 'ENOENT')) {
    throw error
  }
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
