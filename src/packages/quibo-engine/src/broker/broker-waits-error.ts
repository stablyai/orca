import { EngineError } from '../contracts'

export const WAITS_FOR_APP =
  'Finished. Quibo is closed on the computer that runs this agent, so the work is not on GitHub yet. Open Quibo there and it goes on by itself.'

/** Nothing was refused: the same call can work once Quibo runs again. */
export class BrokerWaitsError extends EngineError {
  constructor() {
    super('offline', 'Quibo is closed on this computer, so nothing can reach GitHub')
  }
}
