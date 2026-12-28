import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import type { CodexAuthIdentity } from './codex-auth-identity'

type Login = Pick<
  CodexManagedAccount,
  'email' | 'providerAccountId' | 'workspaceAccountId' | 'lastAuthenticatedAt'
>

export function bindCodexUser(login: Login, id: string | null | undefined) {
  const { email, providerAccountId, workspaceAccountId, lastAuthenticatedAt } = login
  if (!id || (!providerAccountId?.trim() && !workspaceAccountId?.trim())) {
    return undefined
  }
  return { id, email, providerAccountId, workspaceAccountId, lastAuthenticatedAt }
}

// Older builds can spread a row into a different sign-in without replacing its user.
export function savedCodexUser(account: CodexManagedAccount) {
  const user = account.chatgptUser
  return user?.id &&
    user.email === account.email &&
    user.providerAccountId === account.providerAccountId &&
    user.workspaceAccountId === account.workspaceAccountId &&
    user.lastAuthenticatedAt === account.lastAuthenticatedAt
    ? user
    : undefined
}

export function codexLoginFields(identity: CodexAuthIdentity, lastAuthenticatedAt: number) {
  const { email, providerAccountId, workspaceAccountId, workspaceLabel } = identity
  if (!email) {
    throw new HostCopyError('codexLoginWithoutEmail')
  }
  const login = {
    email,
    providerAccountId,
    workspaceAccountId,
    workspaceLabel,
    lastAuthenticatedAt
  }
  return { ...login, chatgptUser: bindCodexUser(login, identity.chatgptUserId) }
}
