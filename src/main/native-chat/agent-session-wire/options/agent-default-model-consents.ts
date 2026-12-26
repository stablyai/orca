// In memory on purpose: a restart, or any write but the agreed one, asks the person again.
const consents = new Map<string, string>()

export function grantAgentDefaultModelConsent(sessionId: string, model: string): void {
  consents.set(sessionId, model)
}

/** Drops an agreement a refused or failed create never spent. */
export function withdrawAgentDefaultModelConsent(sessionId: string, model: string): void {
  if (consents.get(sessionId) === model) {
    consents.delete(sessionId)
  }
}

/** Drops an agreement the chat's newest pick is not about. */
export function keepAgentDefaultModelConsentFor(sessionId: string, model: string): void {
  if (consents.get(sessionId) !== model) {
    consents.delete(sessionId)
  }
}

/** Spends the agreement; it covers one write, whatever became of that write. */
export function takeAgentDefaultModelConsent(sessionId: string, model: string): boolean {
  const agreed = consents.get(sessionId) === model
  consents.delete(sessionId)
  return agreed
}
