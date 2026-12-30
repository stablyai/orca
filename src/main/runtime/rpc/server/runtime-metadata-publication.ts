import type { RuntimeMetadata } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { ClientAdmission } from './client-admission'
import type { LiveTransports } from './live-transports'
import { writeRuntimeMetadata } from './runtime-metadata'
import {
  watchRuntimeMetadataOwnership,
  type RuntimeMetadataOwnershipWatch
} from './runtime-metadata-ownership-watch'

/** The file local clients read to find this runtime, and the watch that keeps it ours. */
export class RuntimeMetadataPublication {
  private ownershipWatch: RuntimeMetadataOwnershipWatch | null = null

  constructor(
    private readonly options: {
      userDataPath: string
      pid: number
      authToken: string
      pollIntervalMs: number
    },
    private readonly host: {
      runtime: { parts: { host: Pick<RuntimeHostPart, 'getRuntimeId' | 'getStartedAt'> } }
      admission: Pick<ClientAdmission, 'isCandidate'>
      transports: Pick<LiveTransports, 'isServing' | 'metadata'>
    }
  ) {}

  write(): void {
    if (this.host.admission.isCandidate) {
      return
    }
    const metadata: RuntimeMetadata = {
      runtimeId: this.host.runtime.parts.host.getRuntimeId(),
      pid: this.options.pid,
      transports: this.host.transports.metadata,
      authToken: this.options.authToken,
      startedAt: this.host.runtime.parts.host.getStartedAt()
    }
    writeRuntimeMetadata(this.options.userDataPath, metadata)
  }

  /** Republishes metadata lost to a dead runtime. A fenced candidate has published none, so it starts at commit. */
  watchOwnership(): void {
    if (this.host.admission.isCandidate || this.ownershipWatch) {
      return
    }
    const { pid, userDataPath, pollIntervalMs } = this.options
    this.ownershipWatch = watchRuntimeMetadataOwnership({
      userDataPath,
      ownedPid: pid,
      ownedRuntimeId: this.host.runtime.parts.host.getRuntimeId(),
      pollIntervalMs,
      republish: () => {
        // Never publish torn-down endpoints.
        if (!this.host.transports.isServing) {
          return
        }
        this.write()
      },
      onReclaim: (previous) => {
        console.warn(
          `[runtime] Reclaimed orca-runtime.json from a dead runtime (pid ${previous?.pid ?? 'none'}); republished pid ${pid}.`
        )
      }
    })
  }

  checkOwnership(): Promise<void> {
    return this.ownershipWatch?.check() ?? Promise.resolve()
  }

  stopWatching(): void {
    this.ownershipWatch?.stop()
    this.ownershipWatch = null
  }
}
