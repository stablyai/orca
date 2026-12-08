const EMPTY_ORDER: readonly string[] = []

let activeProvider: (() => readonly string[]) | null = null

export function setActiveCanonicalProjectOrderProvider(
  provider: (() => readonly string[]) | null
): () => void {
  activeProvider = provider
  return () => {
    if (activeProvider === provider) {
      activeProvider = null
    }
  }
}

export function getActiveCanonicalProjectOrder(): readonly string[] {
  return activeProvider ? activeProvider() : EMPTY_ORDER
}
