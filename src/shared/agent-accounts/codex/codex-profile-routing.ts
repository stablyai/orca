/** The pane's path to the plain-text selection pointer file Orca rewrites on every Codex account
 *  switch. An empty or absent file means System default; a non-empty path is the selected managed
 *  `CODEX_HOME`. */
export const CODEX_PROFILE_POINTER_ENV = 'ORCA_CODEX_PROFILE_POINTER'

/** Relative path segments under Orca's userData directory for the host Codex selection pointer. */
export const CODEX_PROFILE_POINTER_SEGMENTS = ['codex-runtime-home', 'selected-host'] as const
