// Keep DOM nodes out of modal data while capturing focus before the loading dialog takes it.
const openingFocus = new WeakMap<object, Element>()
const typedQueries = new WeakMap<object, string>()

export function createCmdJOpenSession(data: Record<string, unknown>): Record<string, unknown> {
  const session = { ...data }
  const focused = globalThis.document?.activeElement
  if (focused) {
    openingFocus.set(session, focused)
  }
  return session
}

export function getCmdJOpeningFocus(session: object): Element | null {
  return openingFocus.get(session) ?? document.activeElement
}

/** Keeps text typed into the loading dialog for the palette that replaces it. */
export function setCmdJTypedQuery(session: object, query: string): void {
  typedQueries.set(session, query)
}

export function takeCmdJTypedQuery(session: object): string | undefined {
  const query = typedQueries.get(session)
  typedQueries.delete(session)
  return query
}
