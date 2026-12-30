// Shell and prompt bookkeeping can vary per capture.
export const SHELL_BOOKKEEPING_VARIABLES: ReadonlySet<string> = new Set([
  '_',
  'SHLVL',
  'TERM_SESSION_ID',
  'SHELL_SESSION_ID',
  'ATUIN_HISTORY_ID',
  'ATUIN_SESSION',
  'FNM_MULTISHELL_PATH',
  'MCFLY_HISTORY',
  'MCFLY_SESSION_ID',
  'POSH_SESSION_ID',
  'STARSHIP_SESSION_KEY'
])
