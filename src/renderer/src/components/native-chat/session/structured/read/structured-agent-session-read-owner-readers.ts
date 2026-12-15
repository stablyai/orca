import type { StructuredAgentSessionReadEffects } from './structured-agent-session-read-owner-contract'

export function createReadOwnerReaders(
  activations: ReadonlyMap<symbol, StructuredAgentSessionReadEffects>,
  restartRead: (effects: StructuredAgentSessionReadEffects | undefined) => void
) {
  const preferred = (): StructuredAgentSessionReadEffects | undefined =>
    [...activations.values()].find((effects) => effects.showsPromptSuggestions !== false) ??
    activations.values().next().value
  return {
    preferred,
    reconcile(before: StructuredAgentSessionReadEffects | undefined) {
      const after = preferred()
      if (!before || !after || before.showsPromptSuggestions !== after.showsPromptSuggestions) {
        restartRead(after)
      }
    },
    resync() {
      const effects = preferred()
      if (effects) {
        restartRead(effects)
      }
    }
  }
}
