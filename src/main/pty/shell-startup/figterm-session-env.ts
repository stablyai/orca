// These identify an existing figterm wrapper. Inheriting them skips setup in a fresh pane.
export const FIGTERM_SESSION_ENV_KEYS = ['Q_TERM', 'Q_TERM_TMUX', 'QTERM_SESSION_ID'] as const
