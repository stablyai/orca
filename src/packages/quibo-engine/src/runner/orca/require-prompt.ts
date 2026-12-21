import { EngineError } from '../../contracts'
import type { OrcaCli } from './orca-cli'

/** An agent left without its prompt would idle as `live` for ever. */
export async function requirePrompt(
  cli: OrcaCli,
  delivery: string | undefined,
  handle: string | null
): Promise<void> {
  if (delivery !== 'not-delivered') {
    return
  }
  if (handle) {
    await cli.closeTerminal(handle)
  }
  throw new EngineError('invalid', 'Orca started the agent but did not deliver its prompt')
}
