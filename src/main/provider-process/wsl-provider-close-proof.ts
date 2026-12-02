import { createHash } from 'node:crypto'
import { lstat, unlink } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { openDirectory } from '../../shared/open-directory'
import {
  bestEffortFsyncDirectory,
  writeSecureFileAsync
} from '../../shared/secure-storage/secure-file-async-write'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'
import { readOrcadProcessIncarnation } from '../orcad/instance-lock/orcad-process-start-time'
import { isWslGuestProcess } from '../wsl/filesystem/wsl-guest-windows-drive-path'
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

/** An explicit WSL close outlives the writer lease if its descendants still lack exit proof. */
export class WslProviderCloseProofs {
  private readonly active = new Map<string, Set<() => boolean>>()

  constructor(
    private readonly directory: string,
    private readonly distroInstance: () => string | null
  ) {}

  async begin(workload: DirectWorkload, current: () => boolean): Promise<ProviderCloseProof> {
    const distro = this.distroInstance()
    if (!distro || !current()) {
      throw new Error('WSL direct provider close identity is unavailable')
    }
    const body = JSON.stringify({ distro, ...workload })
    if (Buffer.byteLength(body) > MAX_PROOF_BYTES) {
      throw new Error('WSL direct provider close identity exceeds its size limit')
    }
    const hash = createHash('sha256').update(body).digest('hex')
    const path = join(this.directory, `${hash}.json`)
    const existed = await lstat(path).then(
      () => true,
      (error: unknown) => {
        if (hasErrorCode(error, 'ENOENT')) {
          return false
        }
        throw error
      }
    )
    const written = await writeSecureFileAsync(path, body, {
      durable: true,
      shouldPublish: current
    })
    if (!written || !current()) {
      if (written && !existed) {
        await this.retire(path)
      }
      throw new Error('WSL direct provider close was superseded')
    }
    const owners = this.active.get(path) ?? new Set<() => boolean>()
    this.active.set(path, owners)
    return {
      observe: (proven) => owners.add(proven),
      settle: () => this.recheck(path).then(() => {})
    }
  }

  async hasPending(): Promise<boolean> {
    const distro = this.distroInstance()
    try {
      for await (const entry of await openDirectory(this.directory)) {
        if (!RECEIPT_NAME.test(entry.name)) {
          continue
        }
        const path = join(this.directory, entry.name)
        if (!entry.isFile() || !distro) {
          return true
        }
        const { buffer, stats } = await readNodeFileWithinLimit(path, MAX_PROOF_BYTES, {
          regularFileOnly: true
        }).catch((error: unknown) => {
          // The exact in-process owner can retire a receipt after the directory listed it.
          if (hasErrorCode(error, 'ENOENT')) {
            return { buffer: null, stats: null }
          }
          throw error
        })
        if (!buffer || !stats) {
          continue
        }
        const proofDistro: unknown = JSON.parse(buffer.toString('utf8')).distro
        if (
          (stats.mode & 0o077) !== 0 ||
          typeof proofDistro !== 'string' ||
          !DISTRO_INSTANCE.test(proofDistro) ||
          `${createHash('sha256').update(buffer).digest('hex')}.json` !== entry.name
        ) {
          return true
        }
        if (proofDistro !== distro) {
          await this.retire(path)
        } else if (!(await this.recheck(path))) {
          return true
        }
      }
      return this.active.size > 0
    } catch (error) {
      return this.active.size > 0 || !hasErrorCode(error, 'ENOENT')
    }
  }

  private async recheck(path: string): Promise<boolean> {
    const owners = this.active.get(path)
    if (!owners?.size || ![...owners].every((proven) => proven())) {
      return false
    }
    await this.retire(path)
    return true
  }

  private async retire(path: string): Promise<void> {
    await unlink(path).catch((error: unknown) => {
      if (!hasErrorCode(error, 'ENOENT')) {
        throw error
      }
    })
    await bestEffortFsyncDirectory(this.directory)
    this.active.delete(path)
  }
}

let proofs: WslProviderCloseProofs | null = null
let localDistroInstance: string | null = null

export function wslProviderCloseProofs(): WslProviderCloseProofs | null {
  // A server launched over SSH in the same guest has to see the same evidence.
  if (process.platform !== 'linux' || !(isWslGuestProcess() || /microsoft|wsl/i.test(release()))) {
    return null
  }
  return (proofs ??= new WslProviderCloseProofs(
    join(providerOwnershipDirectory(), 'wsl-close'),
    () => {
      if (!localDistroInstance) {
        const init = readOrcadProcessIncarnation(1)
        localDistroInstance = init && `${init.bootId}:${init.linuxStartTicks}`
      }
      return localDistroInstance
    }
  ))
}
