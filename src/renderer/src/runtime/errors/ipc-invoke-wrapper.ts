/** Strips only Electron's invoke wrapper; unlike extractIpcErrorMessage in ipc-error.ts, known refusals stay untranslated. */
export function stripIpcInvokeWrapper(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) {
    return fallback
  }
  const match = err.message.match(/Error invoking remote method '[^']*': (?:Error: )?(.+)/)
  return match ? match[1] : err.message
}
