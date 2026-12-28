/** Case-insensitive language row match without depending on the host locale. */
export function languageBrowserMatches(query: string, ...terms: string[]): boolean {
  const needle = query.trim().toLowerCase()
  return terms.join(' ').toLowerCase().includes(needle)
}
