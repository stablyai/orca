import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { acpReplacementDropsUnlistedModel } from './acp-session-reopen-failure'

/**
 * The newest replacement's reason, which decides whether sends are judged (acp-replacement-selection):
 * this start's takeover, unless it only migrates a cursor that never recorded its MCP servers (no
 * replacement of its own), else the chain's newest. Also marks a chain replacement as replaced.
 */
export function acpResolveReplacementReason(
  options: { replacedBackend: boolean; replacementReason: string | undefined },
  takeover: { replaces?: { reason: string } } | null,
  resume: Pick<NonNullable<AcpStructuredLaunch['resume']>, 'cursor' | 'lossKeys'> | null,
  backend: { recordsMcpServers?(cursor: string | undefined): boolean }
): void {
  const taken = takeover?.replaces?.reason
  const migration =
    taken === 'mcp-servers-changed' && backend.recordsMcpServers?.(resume?.cursor) === false
  const newest = resume?.lossKeys.findLast(({ reason }) => acpReplacementDropsUnlistedModel(reason))
  if (newest) {
    options.replacedBackend = true
  }
  options.replacementReason =
    (acpReplacementDropsUnlistedModel(taken) && !migration ? taken : undefined) ?? newest?.reason
}
