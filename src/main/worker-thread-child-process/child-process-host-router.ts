import { classifyGitCommand } from '../../shared/git/commands/git-command-classification'
import type {
  WorkerThreadChildSpec,
  WorkerThreadProviderOwnerSpec
} from './worker-thread-child-process-protocol'
import type { WorkerThreadChildProcess } from './worker-thread-child-stdin'

export type WorkerRouteSpec = {
  program: string
  args?: readonly string[]
  terminationBarrier?: unknown
}

export type ChildProcessPool = {
  isBreakerOpen(): boolean
  available(): boolean
  isReady(): boolean
  whenReady(): Promise<boolean>
  spawn(spec: WorkerThreadChildSpec): WorkerThreadChildProcess
  spawnProviderOwner(spec: WorkerThreadProviderOwnerSpec): Promise<{ pid: number }>
  dispose(): void
}

function normalizedBinaryName(program: string): string {
  const leaf = program.replace(/\\/g, '/').split('/').at(-1)?.toLowerCase() ?? ''
  return leaf.replace(/\.exe$/i, '')
}

/** Explicit read-only Git allowlist for the utility-process host; mutations and hook-bearing commands stay in-process. */
export function usesReadOnlyGitHost(spec: WorkerRouteSpec): boolean {
  if (spec.terminationBarrier) {
    return false
  }
  if (normalizedBinaryName(spec.program) !== 'git') {
    return false
  }
  return classifyGitCommand(spec.args ?? []) === 'read'
}

/** Routes allowlisted read-only Git commands to a breaker-protected utility host, falling back in-process when tripped. */
export class ChildProcessHostRouter {
  constructor(
    private readonly inProcess: ChildProcessPool,
    private hosted: ChildProcessPool | null = null
  ) {}

  setHosted(hosted: ChildProcessPool | null): void {
    this.hosted?.dispose()
    this.hosted = hosted
  }

  private wantsHosted(spec?: WorkerRouteSpec): boolean {
    return Boolean(this.hosted && spec && usesReadOnlyGitHost(spec) && !this.hosted.isBreakerOpen())
  }

  available(spec?: WorkerRouteSpec): boolean {
    if (this.wantsHosted(spec)) {
      return this.hosted!.available() || this.inProcess.available()
    }
    return this.inProcess.available()
  }

  isReady(spec?: WorkerRouteSpec): boolean {
    if (this.wantsHosted(spec)) {
      if (this.hosted!.isReady()) {
        return true
      }
      if (this.hosted!.isBreakerOpen()) {
        return this.inProcess.isReady()
      }
      return false
    }
    return this.inProcess.isReady()
  }

  async whenReady(spec?: WorkerRouteSpec): Promise<boolean> {
    if (this.wantsHosted(spec)) {
      const ready = await this.hosted!.whenReady()
      if (ready) {
        return true
      }
      return this.inProcess.whenReady()
    }
    return this.inProcess.whenReady()
  }

  spawn(spec: WorkerThreadChildSpec): WorkerThreadChildProcess {
    if (this.wantsHosted(spec) && this.hosted!.available()) {
      return this.hosted!.spawn(spec)
    }
    return this.inProcess.spawn(spec)
  }

  spawnProviderOwner(spec: WorkerThreadProviderOwnerSpec): Promise<{ pid: number }> {
    return this.inProcess.spawnProviderOwner(spec)
  }
}
