import { NotImplementedError, type EngineClient } from '../contracts'

export async function serveMcp(_client: EngineClient): Promise<void> {
  throw new NotImplementedError('mcp')
}
