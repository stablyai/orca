import type { Repo } from '#shared/repository/repo-types'
import { agentAccountPinsDropped } from '#shared/agent-accounts/agent-account-pin'
import type { RepoUpdate } from '#shared/rpc-contract/projects/repo-update'

/** True when a host from before one of these fields drops it and still answers with its row. */
export function repoUpdateDroppedByOlderHost(
  sent: RepoUpdate,
  saved: Repo | null | undefined
): boolean {
  return (
    agentAccountPinsDropped(sent, saved) ||
    (sent.dictationTerms !== undefined &&
      JSON.stringify(saved?.dictationTerms ?? []) !== JSON.stringify(sent.dictationTerms)) ||
    // Hidden projects: a dropped field would otherwise read as hidden.
    (sent.hiddenAt !== undefined && (saved?.hiddenAt ?? null) !== sent.hiddenAt) ||
    (sent.browserProfileId !== undefined &&
      (saved?.browserProfileId ?? null) !== sent.browserProfileId)
  )
}
