import { notImplemented, type EngineContext, type RunnerHost } from '../../contracts'

export function createFakeRunner(_context: EngineContext): RunnerHost {
  return notImplemented<RunnerHost>('runner.fake')
}
