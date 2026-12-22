import type { EngineContext, RunnerHost } from '../../contracts'
import { execProcess } from './orca-cli'
import { createOrcaRunnerWith } from './orca-runner'
import { findPaneSession } from './pane-session'

export function createOrcaRunner(context: EngineContext): RunnerHost {
  return createOrcaRunnerWith(context, execProcess, findPaneSession)
}
