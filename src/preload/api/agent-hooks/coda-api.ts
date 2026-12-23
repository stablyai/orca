import type { CommitMessageModel } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'

export type CodaApi = {
  /** The local coda home's freshest catalog file, parsed by the main process. */
  readModelCatalog: () => Promise<CommitMessageModel[] | null>
}
