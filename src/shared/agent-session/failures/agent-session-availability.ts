import { agentSessionSetupFor } from '../lifecycle/launch/agent-session-setup-commands'

export type AgentSessionAccountKind = 'managed' | 'system' | 'bundled'

export function isAgentSessionAccountKind(value: unknown): value is AgentSessionAccountKind {
  return value === 'managed' || value === 'system' || value === 'bundled'
}

/** Host-probed chat/account unavailability; absent older-host/pending verdicts remain unknown and display nothing. */
export type AgentSessionUnavailable =
  | { reason: 'notSignedIn'; account?: AgentSessionAccountKind }
  | { reason: 'cliMissing' }
  | { reason: 'agentCommandNotRunnable' }

/** A reason this build does not know reads as unknown, never as a different reason. */
export function readAgentSessionUnavailable(value: unknown): AgentSessionUnavailable | null {
  if (typeof value !== 'object' || value === null || !('reason' in value)) {
    return null
  }
  if (value.reason === 'cliMissing' || value.reason === 'agentCommandNotRunnable') {
    return { reason: value.reason }
  }
  if (value.reason !== 'notSignedIn') {
    return null
  }
  const account = 'account' in value ? value.account : undefined
  return {
    reason: 'notSignedIn',
    ...(isAgentSessionAccountKind(account) ? { account } : {})
  }
}

export function agentSessionSignInCopyId(provider: string, account?: AgentSessionAccountKind) {
  const signIn = agentSessionSetupFor(provider)
  return signIn?.agent === 'claude'
    ? account === 'managed'
      ? 'claudeManagedNotSignedIn'
      : 'claudeSystemNotSignedIn'
    : signIn?.agent === 'codex'
      ? account === 'managed'
        ? 'codexManagedNotSignedIn'
        : 'codexSystemNotSignedIn'
      : signIn?.agent === 'antigravity'
        ? account === 'system'
          ? 'antigravitySystemNotSignedIn'
          : 'antigravityNotSignedIn'
        : signIn?.agent === 'codebuddy' && account === 'bundled'
          ? 'codebuddyBundledNotSignedIn'
          : account === 'bundled'
            ? 'agentNotSignedIn'
            : signIn && 'slashCommand' in signIn
              ? 'interactiveAgentNotSignedIn'
              : signIn?.loginCommand.length
                ? 'agentCommandNotSignedIn'
                : 'agentNotSignedIn'
}
