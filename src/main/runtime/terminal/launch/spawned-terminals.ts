import { getRegisteredSshState } from '../../../ssh/targets/ssh-target-registry'
import {
  toSshExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'

type SpawnBinding = {
  tabId: string
  leafId: string
  terminalHandle: string
  incarnationId?: PtyIncarnationId
}

export type SpawnedTerminalsHost = {
  registerHandle(ptyId: string, handle: string): void
  prepareExecutionContext(ptyId: string, wslDistro: string): void
  registerPty(
    ptyId: string,
    worktreeId: string,
    connectionId: string | null,
    binding?: SpawnBinding
  ): void
  getOrCreateRecord(ptyId: string): RuntimePtyWorktreeRecord | null
  issueHandle(pty: RuntimePtyWorktreeRecord): string
  assertRegistrationAllowed(result: PtySpawnResult): void
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
}

/** Gives a process main just started its handle, its workspace and its record, in that order. */
export class SpawnedTerminals {
  constructor(private readonly host: SpawnedTerminalsHost) {}

  /** Throws for a process that exited before it could be registered. */
  assertRegistrationAllowed(result: PtySpawnResult): void {
    this.host.assertRegistrationAllowed(result)
  }

  bind(
    result: Pick<PtySpawnResult, 'id' | 'wslDistro'>,
    handle: string,
    worktreeId: string,
    connectionId: string | null,
    binding?: SpawnBinding
  ): void {
    this.host.registerHandle(result.id, handle)
    if (result.wslDistro) {
      this.host.prepareExecutionContext(result.id, result.wslDistro)
    }
    this.host.registerPty(result.id, worktreeId, connectionId, binding)
  }

  record(ptyId: string): RuntimePtyWorktreeRecord | null {
    return this.host.getOrCreateRecord(ptyId)
  }

  issueHandle(pty: RuntimePtyWorktreeRecord): string {
    return this.host.issueHandle(pty)
  }

  executionHostMetadata(
    ptyId: string | null
  ): Pick<RuntimeTerminalCreate, 'executionHostId' | 'hostPlatform' | 'incarnationId'> {
    if (!ptyId) {
      return {}
    }
    const pty = this.host.getPty(ptyId)
    if (!pty) {
      return {}
    }
    if (pty.connectionId) {
      const remotePlatform = getRegisteredSshState(pty.connectionId)?.remotePlatform
      return {
        executionHostId: toSshExecutionHostId(pty.connectionId),
        ...(pty.incarnationId ? { incarnationId: pty.incarnationId } : {}),
        ...(remotePlatform ? { hostPlatform: remotePlatform } : {})
      }
    }
    return {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      ...(pty.incarnationId ? { incarnationId: pty.incarnationId } : {}),
      hostPlatform: pty.isWsl || pty.wslDistro ? 'linux' : process.platform
    }
  }
}
