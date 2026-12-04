import { readCodexPaneSelectionKey } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { ptyIncarnationById } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'

export async function isCodexRestartPtyProvenWsl(ptyId: string): Promise<boolean> {
  const provider = tryGetProviderForPty(ptyId)
  const incarnation = ptyIncarnationById.get(ptyId)
  const recordedLane = await readCodexPaneSelectionKey(ptyId)
  if (
    !provider ||
    tryGetProviderForPty(ptyId) !== provider ||
    ptyIncarnationById.get(ptyId) !== incarnation
  ) {
    return false
  }
  if (recordedLane !== undefined) {
    return recordedLane.startsWith('wsl:')
  }
  // Pinned resumes and older panes can lack an account record. Read launch facts the owner already has.
  return provider.hasProvenWslPty?.(ptyId, incarnation) === true
}
