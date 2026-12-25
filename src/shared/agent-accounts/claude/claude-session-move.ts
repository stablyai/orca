import type { ClaudePaneFolder } from './claude-pane-account-folder'

/** Why `accounts.moveClaudeSession` did not move a terminal. Every reason but `restart_failed`
 *  stops nothing. */
export type ClaudeSessionMoveRefusal =
  /** No live terminal of this host has that pane. */
  | 'not_found'
  /** An SSH, WSL or other server's terminal, a chat, or an Agent Teams lead keeps its own login. */
  | 'not_supported'
  /** The terminal names no Claude conversation to resume. */
  | 'no_session'
  /** Another terminal holds the pane, or it runs another conversation, than the caller chose. */
  | 'session_changed'
  /** Claude is mid-turn: a move stops that work, so the caller must ask with `stopWork`. */
  | 'working'
  /** Claude exited and another program is in front of the terminal, which a move would stop. */
  | 'other_program'
  /** The prompt holds text the person typed and has not sent, which a restart would discard. */
  | 'unsent_text'
  /** The conversation already runs on that account. */
  | 'already_there'
  /** The conversation is in a Claude folder Orca does not manage, so no account can resume it. */
  | 'history_elsewhere'
  /** The account's folder cannot see the conversation's transcript, so `--resume` would fail. */
  | 'history_unreachable'
  /** The account is in another organization, under which Claude cannot resume the conversation. */
  | 'other_organization'
  /** The account is unknown here, or belongs to a WSL distro. */
  | 'account_unavailable'
  | 'needs_sign_in'
  /** Another restart holds the pane, another terminal runs the conversation, or the saved layout
   *  gives the pane to another terminal. */
  | 'busy'
  /** No new terminal took the pane, and the stop may have gone out: the old Claude may be gone,
   *  and the pane resumes the conversation when it is started again. */
  | 'restart_failed'

/** One terminal of a pane: a restart replaces it, so a consent given for it ends there. */
export type ClaudeSessionTerminal = { ptyId: string; incarnationId: string | null }

export type ClaudeSessionMoveResult = { ok: true } | { ok: false; reason: ClaudeSessionMoveRefusal }

/** `accounts.claudeSessionAccount`: the account a Claude terminal's conversation runs on, as its
 *  host reads it, so every window and the phone see a move before Claude's next hook does. */
export type ClaudeSessionAccount = {
  /** Null when no live terminal of this host has that pane with a known conversation, or no
   *  hook has named its folder yet. */
  folder: ClaudePaneFolder | null
  /** The conversation a move would act on; null when the terminal names none. */
  sessionId: string | null
  /** The terminal that runs it; null with `sessionId`. */
  terminal: ClaudeSessionTerminal | null
  /** Accounts (null: System default) in another organization than the conversation's. */
  otherOrganization: (string | null)[]
  /** System default's login is missing or expired, so a move there is refused. */
  systemDefaultNeedsSignIn: boolean
}
