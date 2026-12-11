// The line an observed setup prints when it ends, `<prefix><exit status>`, so the runtime sees it finish.
const SETUP_COMPLETION_PREFIX = '__ORCA_SETUP_COMPLETE__:'

export function setupCompletionMarkerPrefix(completionToken: string): string {
  return `${SETUP_COMPLETION_PREFIX}${completionToken}:`
}

/** Carries an observed Setup's token to the host that spawns its terminal; the host strips it before the shell starts. */
export const SETUP_COMPLETION_TOKEN_ENV = 'ORCA_SETUP_COMPLETION_TOKEN'

export function takeSetupCompletionToken<E extends Record<string, string> | undefined>(
  env: E
): { env: E; token: string | undefined } {
  const token = env?.[SETUP_COMPLETION_TOKEN_ENV]
  if (token === undefined || env === undefined) {
    return { env, token: undefined }
  }
  const rest = { ...env }
  delete rest[SETUP_COMPLETION_TOKEN_ENV]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a copy of E minus one key.
  return { env: rest as E, token: token || undefined }
}
