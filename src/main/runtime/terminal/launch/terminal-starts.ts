import type { TerminalLaunchRecords } from './terminal-launch-records'
import type { TerminalSpawnInputs } from './terminal-spawn-inputs'
import type { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import type { PaneStartFacts } from '../surface/pane-start-facts'
import type { SpawnedTerminals } from './spawned-terminals'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { PtyBackedSessionPublication } from '../../session-tabs/publication/pty-backed-session-publication'

/** What every terminal start in main shares: what its process is given, and where the running one is recorded. */
export type TerminalStarts = {
  launchRecords: TerminalLaunchRecords
  inputs: TerminalSpawnInputs
  launches: RuntimeAgentLaunchPreparation
  paneStarts: PaneStartFacts
  spawned: SpawnedTerminals
  identity: TerminalIdentitySource
  sessionTabs: PtyBackedSessionPublication
}
