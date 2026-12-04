import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'

export type RunRow = {
  id: string
  objective: string
  home_database: string
  coordinator_handle: string | null
  coordinator_pane_key: string | null
  /** Bare coordinator session id; cleared chats use their lineage root. */
  coordinator_orca_session_id: OrcaSessionId | null
  /** The consumer_generation the id was written at; see currentRunCoordinatorOrcaSessionId. */
  coordinator_orca_session_id_generation: number | null
  consumer_generation: number
  legacy: number
  shared: number
  created_at: string
  updated_at: string
}
