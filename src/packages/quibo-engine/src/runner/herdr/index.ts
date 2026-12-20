import type { EngineContext, RunnerHost } from '../../contracts'
import { execProcess } from './herdr-cli'
import { createHerdrRunnerWith } from './herdr-runner'

export function createHerdrRunner(context: EngineContext): RunnerHost {
  return createHerdrRunnerWith(context, execProcess)
}
