import { notImplemented, type EngineContext, type RunnerHost } from '../../contracts'

export function createOrcaRunner(_context: EngineContext): RunnerHost {
  return notImplemented<RunnerHost>('runner.orca')
}
