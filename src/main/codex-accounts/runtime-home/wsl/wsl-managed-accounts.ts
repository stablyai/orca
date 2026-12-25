import {
  codexAuthCouldBelongToManagedAccount,
  codexAuthMatchesManagedAccount
} from '../../credentials/codex-auth-identity'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { CodexReadBackMatch } from '../runtime-home-service-types'
import type { WslCodexAuthRead } from './wsl-codex-auth-batch-reader'

export function getWslManagedHomePath(account: CodexManagedAccount | null): string | null {
  return getWslManagedHomeIdentity(account) ? (account?.managedHomePath ?? null) : null
}

export function getWslManagedHomeIdentity(
  account: CodexManagedAccount | null
): { distro: string; linuxHomePath: string } | null {
  if (!account) {
    return null
  }
  const distro = account.wslDistro?.trim()
  const linuxHomePath = account.wslLinuxHomePath?.trim()
  if (account.managedHomeRuntime === 'wsl' && distro && linuxHomePath?.startsWith('/')) {
    return { distro, linuxHomePath }
  }
  const legacyHome = parseWslUncPath(account.managedHomePath)
  return legacyHome ? { distro: legacyHome.distro, linuxHomePath: legacyHome.linuxPath } : null
}

export function findManagedAccountForRuntimeAuth(
  runtimeAuthContents: string,
  accounts: readonly CodexManagedAccount[],
  authReads: ReadonlyMap<string, WslCodexAuthRead>
): CodexReadBackMatch {
  const matches: { account: CodexManagedAccount; managedAuthContents: string }[] = []
  let unreadableHomeCouldOwnRuntimeAuth = false
  for (const account of accounts) {
    const read = authReads.get(account.id)
    if (read?.kind === 'unreadable') {
      // Keep scanning, but an unreadable possible owner makes any other match ambiguous.
      unreadableHomeCouldOwnRuntimeAuth ||= codexAuthCouldBelongToManagedAccount(
        runtimeAuthContents,
        account
      )
    } else if (
      read?.kind === 'present' &&
      codexAuthMatchesManagedAccount(runtimeAuthContents, account, read.contents)
    ) {
      matches.push({ account, managedAuthContents: read.contents })
    }
  }

  if (unreadableHomeCouldOwnRuntimeAuth) {
    return { kind: 'ambiguous' }
  }
  if (matches.length === 1) {
    return { kind: 'matched', ...matches[0] }
  }
  return { kind: matches.length === 0 ? 'none' : 'ambiguous' }
}
