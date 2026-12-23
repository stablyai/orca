import type { InitializeResponse } from '../generated/acp-protocol.generated'

/** Compaction the agent runs on an extension request rather than on a `/compact` prompt. */
export type AcpCompactRequest = {
  /** What this process takes, or null when it advertises no compaction method. */
  request(
    initialized: InitializeResponse,
    sessionId: string
  ): { method: string; params: unknown; timeoutMs: number } | null
  /** Why the agent did not compact, read from its answer; undefined means it did. */
  refusal(result: unknown): string | undefined
  /** Reported when the running agent advertises no compaction method. */
  unavailable: string
}
