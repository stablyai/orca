import { notImplemented, type EngineContext, type ApiServer } from '../contracts'

export function createApiServer(_context: EngineContext): ApiServer {
  return notImplemented<ApiServer>('api')
}
