import { notImplemented, type EngineContext, type Recovery } from '../contracts'

export function createRecovery(_context: EngineContext): Recovery {
  return notImplemented<Recovery>('recovery')
}
