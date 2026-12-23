import { EngineError, type RunnerHost } from '../contracts'
import type { EngineContext } from '../contracts/context'
import { unsupportedRunner } from './supported-runner'

/** No other way to start an agent cleans its environment, so with the switch on there is none. */
export function refuseOutsideBroker(context: EngineContext, runner: RunnerHost): RunnerHost {
  return {
    ...runner,
    async start(request) {
      const problem = unsupportedRunner(context.config)
      if (problem && (await context.broker.isOn())) {
        throw new EngineError('invalid', problem)
      }
      return runner.start(request)
    }
  }
}
