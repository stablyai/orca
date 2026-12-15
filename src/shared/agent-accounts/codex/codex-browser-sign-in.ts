export const CODEX_CALLBACK_PORT = 1455
export const CODEX_CALLBACK_PATH = '/auth/callback'
export const CODEX_BROWSER_SIGN_IN_MS = 5 * 60_000

/** Check both the CLI's link and the paired server's link before opening a browser. */
export function codexBrowserSignInState(raw: string): string | null {
  try {
    const url = new URL(raw)
    const query = url.searchParams
    const states = query.getAll('state')
    const redirects = query.getAll('redirect_uri')
    const redirect = redirects[0]
    if (
      url.origin !== 'https://auth.openai.com' ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname !== '/oauth/authorize' ||
      redirects.length !== 1 ||
      (redirect !== `http://localhost:${CODEX_CALLBACK_PORT}${CODEX_CALLBACK_PATH}` &&
        redirect !== `http://127.0.0.1:${CODEX_CALLBACK_PORT}${CODEX_CALLBACK_PATH}`) ||
      states.length !== 1 ||
      !states[0]?.trim() ||
      states[0].length > 2048 ||
      query.get('response_type') !== 'code' ||
      query.get('code_challenge_method') !== 'S256' ||
      !query.get('code_challenge')
    ) {
      return null
    }
    return states[0]
  } catch {
    return null
  }
}
