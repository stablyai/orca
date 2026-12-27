/** Retain the login key for restart and same-home moves even when no saved account is known. */
export const UNNAMED_LOGIN = '?'

export function isUnnamedAgyLogin(provider: string | undefined, key: string | undefined): boolean {
  return provider === 'antigravity' && key === UNNAMED_LOGIN
}
