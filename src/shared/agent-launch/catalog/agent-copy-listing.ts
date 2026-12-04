import { normalizeAgentCopies, type AgentCopy } from './agent-copies'

/** The copies a host offers to launch, as `orca agent installed` lists them: turned-off copies are
 *  left out, as the pickers leave them out. */
export function listedAgentCopies(value: unknown): Pick<AgentCopy, 'id' | 'name' | 'agent'>[] {
  return normalizeAgentCopies(value)
    .filter((copy) => !copy.disabled)
    .map(({ id, name, agent }) => ({ id, name, agent }))
}
