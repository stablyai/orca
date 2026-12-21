import type { CodexLaunchAccountBinding } from '../../app-server/codex-app-server-connection-types'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readCodexAuthIdentity } from '../../../codex-accounts/credentials/codex-auth-identity'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  CodexAccountIdentity,
  isCodexSubscriptionAuth
} from '../../../codex-accounts/credentials/codex-account-identity'
import { CodexManagedHomePath } from '../../../codex-accounts/managed-homes/codex-managed-home-path'
import { codexAuthEpochForHome } from './codex-auth-retirement'

export type CodexRefillLogin = { login: string; binding: string; epoch: number }
export type CodexRefillCheck = (
  launch: CodexLaunchAccountBinding | undefined,
  model: string | undefined
) => boolean
export type RefillGuard = { codexRefill?: CodexRefillCheck }
export type CodexRefillTurn = CodexRefillLogin & { model: string; listed?: boolean }

function digest(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function subject(
  id: string,
  identity: Pick<CodexManagedAccount, 'providerAccountId' | 'workspaceAccountId'> & {
    email: string | null
  }
) {
  const { providerAccountId, workspaceAccountId } = identity
  const principal = identity.email?.trim().toLowerCase()
  return principal && providerAccountId && workspaceAccountId
    ? digest([id, principal, providerAccountId, workspaceAccountId])
    : undefined
}

export function codexRefillLogin(owner: CodexManagedAccount): CodexRefillLogin | undefined {
  const login = subject(owner.id, owner)
  if (!login || !(owner.lastAuthenticatedAt > 0)) {
    return
  }
  const epoch = codexAuthEpochForHome(owner.managedHomePath)
  const binding = digest([login, owner.lastAuthenticatedAt])
  return { login: digest([login, epoch]), binding, epoch }
}

// The auth epoch is local to this process. Only the sign-in binding survives a restart.
export async function readCodexLogin(
  home: string | null | undefined,
  id?: string | null,
  verifyVersion = false
): Promise<string | undefined> {
  return (await readCodexRefillIdentity(home, id, verifyVersion))?.login
}

export async function readCodexRefillIdentity(
  home: string | null | undefined,
  id?: string | null,
  verifyVersion = false
) {
  if (!home || id === null || parseWslUncPath(home) || basename(home) !== 'home') {
    return
  }
  try {
    const slot = id ?? basename(dirname(home))
    const epoch = codexAuthEpochForHome(home)
    const trusted = await new CodexManagedHomePath().readHostOwnership(home, slot)
    if (!trusted) {
      return
    }
    const path = join(trusted, 'auth.json')
    const before = verifyVersion && (await stat(path, { bigint: true }))
    const raw = await readFile(path, 'utf8')
    if (before) {
      const after = await stat(path, { bigint: true })
      if (
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs
      ) {
        return
      }
    }
    const identity = isCodexSubscriptionAuth(JSON.parse(raw)) && readCodexAuthIdentity(raw)
    const key = identity && subject(slot, identity)
    return key && epoch === codexAuthEpochForHome(home)
      ? { login: digest([key, epoch]), subject: key }
      : undefined
  } catch {
    return undefined
  }
}

export function currentCodexLogin(
  home: string | null | undefined,
  id?: string | null
): string | undefined {
  if (!home || id === null || parseWslUncPath(home) || basename(home) !== 'home') {
    return
  }
  try {
    const slot = id ?? basename(dirname(home))
    const paths = new CodexManagedHomePath()
    const trusted = paths.assertHostOwnership(home, slot)
    const reader = new CodexAccountIdentity((path, key) =>
      paths.assertHostOwnership(path, key ?? slot)
    )
    const key = subject(slot, reader.readFromTrustedHome(trusted))
    return key && digest([key, codexAuthEpochForHome(home)])
  } catch {
    return undefined
  }
}
