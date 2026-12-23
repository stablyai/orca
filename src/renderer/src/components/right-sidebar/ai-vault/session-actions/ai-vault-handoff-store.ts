import { create } from 'zustand'
import type { AiVaultHandoff } from './ai-vault-handoff-destinations'

// Revealing the destination can unmount the source panel while the host is still preparing.
export const useAiVaultHandoffStore = create<{ handoff: AiVaultHandoff | null }>(() => ({
  handoff: null
}))

/** A late transcript or launch result must not change a newer handoff. */
export function replaceAiVaultHandoff(
  current: AiVaultHandoff,
  next: AiVaultHandoff | null
): boolean {
  if (useAiVaultHandoffStore.getState().handoff !== current) {
    return false
  }
  useAiVaultHandoffStore.setState({ handoff: next })
  return true
}
