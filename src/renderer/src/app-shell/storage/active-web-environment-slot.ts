let activeWebEnvironmentIdReader: (() => string | null) | null = null

/** Registered by web-runtime-session on web clients so desktop boot stays free of web E2EE/crypto imports. */
export function registerActiveWebEnvironmentIdReader(reader: () => string | null): void {
  activeWebEnvironmentIdReader = reader
}

export function getActiveWebEnvironmentId(): string | null {
  return activeWebEnvironmentIdReader?.() ?? null
}
