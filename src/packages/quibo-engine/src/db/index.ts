import { notImplemented, type EngineContext, type Database } from '../contracts'

export function createDatabase(_context: EngineContext): Database {
  return notImplemented<Database>('db')
}
