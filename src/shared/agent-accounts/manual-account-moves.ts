/** Whether an account picked by hand asks about the provider's sessions on other accounts. */
export function manualAccountMovesEnabled(provider: string): boolean {
  return provider === 'claude'
}
