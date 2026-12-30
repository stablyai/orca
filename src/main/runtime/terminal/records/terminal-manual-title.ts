/** A saved tab title wins; otherwise keep the rename while a saved tab has no custom title. */
export function resolveTerminalManualTitle(
  savedTabTitle: string | null | undefined,
  renamedTitle: string | null | undefined
): string | null {
  return savedTabTitle?.trim() || renamedTitle || null
}
