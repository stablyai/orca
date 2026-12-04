import { randomUUID } from 'node:crypto'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { ProviderAcquisitionStarts } from '../../provider-process/provider-acquisition-starts'
import { acpSpawnWindowKey } from '../launch/acp-launch-gate'
import { copyAcpConversation } from './acp-conversation-copy'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

/** Copy children never gate the original chat's start. */
export class AcpConversationCopies {
  private readonly children = new ProviderAcquisitionStarts<AcpStructuredConnection>()
  private readonly shutdown = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()

  constructor(private readonly deps: AcpStructuredSessionAdapterDeps) {}

  copy: NonNullable<StructuredAgentSessionAdapter['copyConversation']> = async (input) => {
    const gate = this.deps.spec.launchGate?.enter(this.shutdown.signal)
    const signal = gate?.signal ?? this.shutdown.signal
    let tracked: AcpStructuredConnection | undefined
    let releaseSpawnWindow: (() => void) | undefined
    const release = (): void => {
      const fn = releaseSpawnWindow
      releaseSpawnWindow = undefined
      fn?.()
    }
    try {
      releaseSpawnWindow = await this.deps.spec.launchGate?.enterSpawnWindow(
        acpSpawnWindowKey(input.accountHome),
        signal
      )
      const copy = copyAcpConversation(this.deps, input, {
        signal,
        track: (connection) => {
          tracked = connection
          connection.onExit(release)
          this.children.retainFailed(randomUUID(), connection)
          this.deps.spec.launchGate?.retain(connection)
        }
      })
      this.pending.add(copy)
      try {
        const copied = await copy
        release()
        return copied
      } finally {
        this.pending.delete(copy)
      }
    } finally {
      if (!tracked || tracked.exited) {
        release()
      }
      gate?.leave()
    }
  }

  async closeAll(): Promise<boolean> {
    this.shutdown.abort()
    await Promise.allSettled(this.pending)
    const closed = await Promise.all(
      this.children.failedSessionIds().map((id) => this.children.stopFailed(id))
    )
    return closed.every(Boolean)
  }
}
