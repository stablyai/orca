import type { AgentSessionAccountKind } from '../../failures/agent-session-availability'

/** A host with this runs Sign in itself (terminal.signInAgent); older hosts get the typed command. */
export const AGENT_SIGN_IN_RUNTIME_CAPABILITY = 'terminal.sign-in-agent.v1' as const

export type AgentSignInRequest = {
  agent: string
  account?: AgentSessionAccountKind
  /** The viewer is another device, so a localhost browser callback can't reach it. */
  remote: boolean
  /** One per click; a retry of a lost reply resends it with `retry`. */
  mutationId: string
  retry?: boolean
  /** The viewer's group, where a new sign-in tab opens. */
  targetGroupId?: string
}

/** What a finished sign-in pane printed and how it ended. */
export type AgentSignInOutput = {
  exitCode: number
  data: string
  cols: number
  rows: number
  truncated: boolean
}

export type AgentSignInResult = {
  /** `revealed`: this agent and account already had a sign-in tab, live or finished. */
  outcome: 'started' | 'revealed'
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string
}

export const AGENT_SIGN_IN_ERRORS = {
  shellEnvironment: 'agent_sign_in_shell_environment_unavailable',
  busy: 'agent_sign_in_busy',
  expired: 'agent_sign_in_expired',
  gone: 'agent_sign_in_gone',
  hostChanged: 'agent_sign_in_host_changed',
  unsupported: 'agent_sign_in_unsupported'
} as const

const AGENT_SIGN_IN_ERROR_COPY: Record<string, string> = {
  [AGENT_SIGN_IN_ERRORS.shellEnvironment]:
    "Orca couldn't read your shell environment for sign-in. Try again.",
  [AGENT_SIGN_IN_ERRORS.busy]: 'Orca is still preparing another sign-in. Try again in a moment.',
  [AGENT_SIGN_IN_ERRORS.expired]: 'Sign-in took too long to start. Try again.',
  [AGENT_SIGN_IN_ERRORS.gone]: 'That sign-in is no longer available — click Sign in again.',
  [AGENT_SIGN_IN_ERRORS.hostChanged]:
    'The terminal host changed while sign-in was starting. Try again.',
  [AGENT_SIGN_IN_ERRORS.unsupported]: "This agent can't sign in from here."
}

/** The sentence a viewer shows for a refused sign-in, or null for an error it words itself. */
export function agentSignInErrorCopy(message: string | undefined): string | null {
  if (!message) {
    return null
  }
  const code = Object.keys(AGENT_SIGN_IN_ERROR_COPY).find((key) => message.includes(key))
  return code ? (AGENT_SIGN_IN_ERROR_COPY[code] ?? null) : null
}
