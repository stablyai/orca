import type { AgentModelCatalogReadRecords } from './agent-model-catalog-running-account'
import type { AgentModelCatalogReadOperation } from './agent-model-catalog-operation'

/** What a refresh resolves, captured when it starts; no reader's session, deadline or callback. */
export type AgentModelCatalogLaunch = {
  agent: string
  records: AgentModelCatalogReadRecords
  workspacePath?: string | null
  inSessionWorkspace?: true
  legacy?: boolean
  /** Named config profile whose model catalog this launch selects. */
  profile?: string
  /** Resolves saved scope only and lists nothing (a saved-only read, or a deleted chat's). */
  passive: boolean
  bindingKey: string
  identity: string
}

export type AgentModelCatalogRefresh = {
  current: () => boolean
  /** Its scope is bound and the listing it found started (or none was due), or it ended. */
  listing: Promise<void>
  /** Its inputs are checked (a due listing reruns the lookup next, or it is bound), or it ended. */
  inputsChecked: Promise<void>
  /** The folder's default settings reached its binding, or it ended. */
  defaults: Promise<void>
  /** Its listing ingested and the account's list seeded, or it ended. */
  done: Promise<void>
  hold: (reader: AgentModelCatalogReadOperation) => void
  /** Also lists efforts for a reader's selected model. */
  want: (model: string | undefined) => void
  /** Lists its catalog again once its scope is resolved (a user's Refresh). */
  relist: () => void
}
