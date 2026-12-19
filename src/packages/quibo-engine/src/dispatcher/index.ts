import { notImplemented, type EngineContext, type Dispatcher } from '../contracts'

export function createDispatcher(_context: EngineContext): Dispatcher {
  return notImplemented<Dispatcher>('dispatcher')
}
