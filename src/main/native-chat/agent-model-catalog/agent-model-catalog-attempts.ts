import { captureDescendantSnapshot } from '../../pty/process-retirement/pty-descendant-termination'
import {
  snapshotWindowsProcessTree,
  verifyWindowsProcessTreeGone
} from '../../windows/windows-process-tree-identity'
import {
  providerDescendantsGone,
  recheckProviderDescendants
} from '../../provider-process/provider-process-teardown'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import type { StructuredAgentResolutionOperation } from '../agent-launch/structured-agent-command-resolution'
import type { AgentModelCatalogProgress } from './agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import { AgentModelCatalogListingStoppedError } from './agent-model-catalog-failures'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from './agent-model-catalog-listing-waiters'

/** Half a picker's wait, since the process starts later than the wait a Retry follows. */
const AGENT_MODEL_CATALOG_SLOW_LISTING_MS = AGENT_MODEL_CATALOG_PICKER_WAIT_MS / 2

type VerifyTree = () => Promise<boolean>

type Observation = {
  read: () => AgentModelCatalogSuccess
  known: (model: string) => boolean
}

/** The abort reason travels through composed signals, including the ACP launch gate. */
export class AgentModelCatalogRestart extends AgentModelCatalogListingStoppedError {
  private readonly pending = new Map<() => void, VerifyTree | null>()

  constructor(private readonly finished: () => void) {
    super('Model listing restart requested')
  }

  get blocked(): boolean {
    return this.pending.size > 0
  }

  get waitingForExit(): boolean {
    return Array.from(this.pending.values()).includes(null)
  }

  async recheck(): Promise<void> {
    for (const [release, verify] of this.pending) {
      if (await verify?.()) {
        release()
      }
    }
    if (this.blocked) {
      throw new Error('Previous model listing has not exited')
    }
  }

  async waitForExit(
    connection: AgentModelCatalogProbeConnection,
    closed: unknown,
    verifyGraceful?: VerifyTree
  ): Promise<void> {
    const result = connection.lastCloseResult ?? closed
    const evidence = result && typeof result === 'object' ? result : null
    const rootExited = evidence && 'root' in evidence && evidence.root === 'exited'
    const tree = evidence && 'tree' in evidence ? evidence.tree : undefined
    const graceful =
      tree === null && evidence && !('killDelivered' in evidence && evidence.killDelivered)
        ? verifyGraceful
        : undefined
    if (rootExited && (tree === 'exited' || (await graceful?.()))) {
      return
    }
    const release = this.hold()
    const afterExit = () => {
      const proof = connection.lastCloseResult
      const verify = proof?.[recheckProviderDescendants] ?? graceful
      if (tree === 'exited' || proof?.tree === 'exited') {
        release()
      } else if (verify) {
        this.pending.set(release, verify)
      }
    }
    if (rootExited) {
      afterExit()
    } else {
      connection.onExit?.(afterExit)
    }
  }

  hold(): () => void {
    const release = (): void => {
      if (this.pending.delete(release) && !this.blocked) {
        this.finished()
      }
    }
    this.pending.set(release, null)
    return release
  }
}

export type AgentModelCatalogProbeConnection = {
  readonly pid?: number
  readonly lastCloseResult?: ProviderProcessCloseResult | null
  onExit?(listener: () => void): void
  close(): Promise<unknown>
}

/** A graceful exit can reparent a listing's children before close gets a tree verdict. */
async function beforeGracefulClose(
  connection: AgentModelCatalogProbeConnection,
  pid: number | undefined
): Promise<VerifyTree | undefined> {
  if (!pid || !connection.onExit) {
    return
  }
  let exited = false
  connection.onExit(() => {
    exited = true
  })
  if (process.platform === 'win32') {
    const tree = await snapshotWindowsProcessTree(pid)
    return !exited && tree
      ? async () => (await verifyWindowsProcessTreeGone(tree).catch(() => null)) === 'exited'
      : undefined
  }
  const snapshot = await captureDescendantSnapshot(pid)
  return !exited && snapshot?.root ? () => providerDescendantsGone(snapshot) : undefined
}

export async function closeCatalogProbe(
  connection: AgentModelCatalogProbeConnection,
  signal?: AbortSignal,
  pid = connection.pid
): Promise<void> {
  const reason: unknown = signal?.reason
  const verify =
    reason instanceof AgentModelCatalogRestart
      ? await beforeGracefulClose(connection, pid).catch(() => undefined)
      : undefined
  let closed: unknown
  try {
    closed = await connection.close()
  } finally {
    if (reason instanceof AgentModelCatalogRestart) {
      await reason.waitForExit(connection, closed, verify)
    }
  }
}

/** One listing's successive processes: a restart replaces only the process, never its readers. */
export function createAgentModelCatalogAttempts(
  stopping: Map<string, AgentModelCatalogRestart>,
  fingerprint: string
) {
  let retry: (() => void) | undefined
  return {
    restartIfSlow(): void {
      retry?.()
    },
    async run(input: {
      stopped: AbortSignal
      current: () => boolean
      publish: (success: AgentModelCatalogSuccess, accountKnown?: boolean) => void
      defer: (observation: Observation | undefined) => void
      demanded: () => ReadonlySet<string>
      list: (
        owner: StructuredAgentResolutionOperation,
        progress: AgentModelCatalogProgress
      ) => Promise<AgentModelCatalogSuccess>
    }): Promise<AgentModelCatalogSuccess> {
      for (;;) {
        const restart = new AbortController()
        let release: (() => void) | undefined
        const signal = AbortSignal.any([input.stopped, restart.signal])
        const current = (): boolean => input.current() && !signal.aborted
        let running = 0
        let startedAt = 0
        const probeStarted = () => {
          running++
          startedAt = Date.now()
          return () => {
            running--
          }
        }
        retry = () => {
          if (
            !current() ||
            running !== 1 ||
            Date.now() - startedAt < AGENT_MODEL_CATALOG_SLOW_LISTING_MS
          ) {
            return
          }
          // Invalidation can retire this listing before its processes finish closing.
          const reason = new AgentModelCatalogRestart(() => stopping.delete(fingerprint))
          stopping.set(fingerprint, reason)
          release = reason.hold()
          input.defer(undefined)
          restart.abort(reason)
        }
        const progress: AgentModelCatalogProgress = Object.assign(
          (success: AgentModelCatalogSuccess, accountKnown?: boolean) => {
            if (current()) {
              input.publish(success, accountKnown)
            }
          },
          {
            defer: (read: Observation['read'], known: Observation['known']) => {
              if (current()) {
                input.defer({ read, known })
              }
            },
            demanded: input.demanded
          }
        )
        try {
          const success = await input.list({ current, signal, probeStarted }, progress)
          if (!restart.signal.aborted || !input.current()) {
            return success
          }
        } catch (error) {
          if (!restart.signal.aborted || !input.current()) {
            throw error
          }
        } finally {
          retry = undefined
          release?.()
        }
        const reason: unknown = restart.signal.reason
        if (reason instanceof AgentModelCatalogRestart && reason.blocked) {
          throw reason
        }
      }
    }
  }
}
