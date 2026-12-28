import { startTransition } from 'react'
import {
  afterAiVaultSessionRemoval,
  type AiVaultListResult,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  hasInputBeenQuietFor,
  scheduleAfterInputQuiet
} from '@/lib/window-activity/input-quiet-scheduler'

const AI_VAULT_PUBLICATION_QUIET_MS = 100
const AI_VAULT_PUBLICATION_MAX_WAIT_MS = 1_000

export class AiVaultSessionPublicationGate {
  private generation = 0
  private pending: { result: AiVaultListResult; cancel: () => void } | null = null

  private published = 0

  /** Applies a list that arrives later unless a list was published meanwhile; cancels don't drop it. */
  showUntilPublished<T>(pending: Promise<T | null>, apply: (value: T) => void): void {
    const published = this.published
    void pending.then((value) => {
      if (value !== null && published === this.published) {
        startTransition(() => apply(value))
      }
    })
  }

  publish(result: AiVaultListResult, apply: (result: AiVaultListResult) => void): void {
    this.cancel()
    const generation = this.generation
    // Counted when it lands: a cancelled publication must not drop a saved list still on its way.
    const land = (next: AiVaultListResult) => {
      this.published += 1
      startTransition(() => apply(next))
    }
    if (hasInputBeenQuietFor(AI_VAULT_PUBLICATION_QUIET_MS)) {
      land(result)
      return
    }
    const cancel = scheduleAfterInputQuiet(
      () => {
        if (generation !== this.generation || !this.pending) {
          return
        }
        const next = this.pending.result
        this.pending = null
        land(next)
      },
      {
        delayMs: 0,
        quietMs: AI_VAULT_PUBLICATION_QUIET_MS,
        idleTimeoutMs: AI_VAULT_PUBLICATION_QUIET_MS,
        maxWaitMs: AI_VAULT_PUBLICATION_MAX_WAIT_MS
      }
    )
    this.pending = { result, cancel }
  }

  // Even an empty result must land so the new scope can leave its loading state.
  removeDeletedSessions(matches: (session: AiVaultSession) => boolean): void {
    const pending = this.pending
    if (pending?.result.sessions.some(matches)) {
      const sessions = pending.result.sessions.filter((session) => !matches(session))
      pending.result = afterAiVaultSessionRemoval(pending.result, sessions)
    }
  }

  cancel(): void {
    this.generation += 1
    this.pending?.cancel()
    this.pending = null
  }
}
