import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultListRow } from './AiVaultVirtualRow'

export type AiVaultPickPhase = 'initial' | 'host-answered'
/** 'done' needs nothing more; 'preview' shows the row's details instead of resuming it. */
export type AiVaultPickOutcome =
  | 'done'
  | 'preview'
  | Promise<void>
  | { waitingForHost: Promise<void> }

export function findListedAiVaultSession(
  rows: readonly AiVaultListRow[],
  sessionId: string
): AiVaultSession | undefined {
  const row = rows.find(
    (candidate) => candidate.type === 'session' && candidate.session.id === sessionId
  )
  return row?.type === 'session' ? row.session : undefined
}

/** A newer pick supersedes a host wait. Once a chat is opening, picks must not start another. */
export function createAiVaultResumePicker() {
  let latestPick = 0
  let opening = false
  return (
    attempt: (phase: AiVaultPickPhase) => AiVaultPickOutcome,
    preview: (afterWait: boolean) => void
  ): void => {
    if (opening) {
      return
    }
    const pick = ++latestPick
    const settle = (outcome: AiVaultPickOutcome, afterWait: boolean): void => {
      if (outcome === 'preview') {
        preview(afterWait)
      } else if (outcome instanceof Promise) {
        opening = true
        const release = (): void => {
          opening = false
        }
        void outcome.then(release, release)
      }
    }
    const outcome = attempt('initial')
    if (typeof outcome === 'object' && 'waitingForHost' in outcome) {
      void outcome.waitingForHost.then(() => {
        if (pick === latestPick) {
          settle(attempt('host-answered'), true)
        }
      })
    } else {
      settle(outcome, false)
    }
  }
}
