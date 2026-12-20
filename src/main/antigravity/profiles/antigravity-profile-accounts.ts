import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AntigravityAccountState } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { getMainHttpClient } from '../../network/http-client'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { orderedAntigravityVault } from '../native-account-order'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { readGoogleIdentityClaims } from '../native-credential-codec'
import { disconnectedAntigravityAccount, type ProfileLogin } from './antigravity-profile-login'
import { profileCredential } from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'

export const profileGrant = (refresh: string | null) =>
  refresh ? createHash('sha256').update(refresh).digest('hex') : undefined

const row = z.object({
  id: z.string().refine(paths.isValidAntigravityAccountId),
  email: z.string().nullable(),
  subject: z.string().nullable(),
  displayName: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  authMethod: z.string(),
  needsReauth: z.boolean(),
  grant: z.string().optional()
})
const metadata = z
  .object({
    revision: z.string().min(1),
    accounts: z.array(row),
    selectedAccountId: z.string().nullable()
  })
  .refine(({ accounts, selectedAccountId }) => {
    const ids = new Set(accounts.map((a) => a.id))
    return (
      ids.size === accounts.length && (selectedAccountId === null || ids.has(selectedAccountId))
    )
  })
export type ProfileAccounts = z.infer<typeof metadata>
export const selectedRow = (state: ProfileAccounts) =>
  state.accounts.find((a) => a.id === state.selectedAccountId)

export function profileAccounts(data = getProfileUserDataPath()) {
  const file = join(paths.antigravityProfilesRoot(data), '.accounts.json')
  async function load() {
    const existing = await lstatIfPresent(file)
    if (!existing) {
      return null
    }
    if (!existing.isFile() || existing.nlink !== 1n || existing.size > 4194304n) {
      throw new Error('Unsafe Antigravity account metadata.')
    }
    return metadata.parse(JSON.parse(await readFile(file, 'utf8')))
  }
  async function upgrade() {
    const legacy = createEncryptedAntigravityAccountStore(
      join(data, 'antigravity-accounts', 'vault'),
      process.platform === 'win32' ? parseAntigravityWindowsSnapshot : undefined
    )
    try {
      const vault = orderedAntigravityVault(await legacy.read(), true)
      return metadata.parse({
        revision: randomUUID(),
        selectedAccountId: vault.selectedAccountId,
        accounts: vault.accounts.map((a) =>
          row.parse({ ...a, grant: undefined, needsReauth: true })
        )
      })
    } catch {
      throw new Error('Antigravity account recovery is required. The original vault was preserved.')
    }
  }
  const transaction = async (change?: (state: ProfileAccounts) => void) => {
    await paths.profileContext(data)
    return withFileTransactionLock(file, async () => {
      const existing = await load()
      const state = existing ?? (await upgrade())
      const previous = state.selectedAccountId
      const updatedAt = selectedRow(state)?.updatedAt
      if (change) {
        change(state)
        state.revision = randomUUID()
      }
      if (!existing || change) {
        const selected = selectedRow(state)
        if (selected && !selected.needsReauth) {
          await paths.requireAntigravityProfile(data, selected.id, homedir())
        }
        const json = JSON.stringify(metadata.parse(state))
        if (Buffer.byteLength(json) > 4194304) {
          throw new Error('Antigravity account metadata is too large.')
        }
        // A crash between files must block launches instead of routing them to the previous login.
        if (previous !== state.selectedAccountId || (!existing && selected)) {
          await paths.writeAntigravityHostPointer(data, null, { unavailable: true })
        }
        await writeFileDurable(durableWriteTempPath(file), file, json, 0o600)
      }
      const selected = selectedRow(state)
      await paths.writeAntigravityHostPointer(
        data,
        selected ? paths.antigravityProfileDir(data, selected.id) : null,
        { unavailable: selected?.needsReauth }
      )
      AGY_HOST_SELECTION.note(state)
      if (selected && existing && selected.id === previous && selected.updatedAt !== updatedAt) {
        AGY_HOST_SELECTION.noteVerifiedLogin(selected.id, { repaired: true })
      }
      return state
    })
  }
  const read = async () => {
    await paths.profileContext(data)
    return (await load()) ?? transaction()
  }
  const account = (state: ProfileAccounts, id: string) => {
    const found = state.accounts.find((a) => a.id === id)
    return (
      found && {
        ...disconnectedAntigravityAccount(data, found),
        needsReauth: found.needsReauth,
        updatedAt: found.updatedAt
      }
    )
  }
  async function login(id?: string): Promise<ProfileLogin> {
    const start = await read()
    const expected = id ? account(start, id) : undefined
    if (id && !expected) {
      throw new Error('Antigravity account was removed.')
    }
    return {
      userDataDir: data,
      account: expected,
      read: async (key) => account(await read(), key),
      verifyIdentity: async (token, signal) => {
        const response = await getMainHttpClient().fetch(
          'https://openidconnect.googleapis.com/v1/userinfo',
          {
            headers: { Authorization: `Bearer ${token}` },
            signal,
            redirect: 'error'
          }
        )
        if (!response.ok) {
          await response.body?.cancel()
          return null
        }
        return readGoogleIdentityClaims(await response.json())
      },
      save: async (next, prior) => {
        const { login: grant } = await profileCredential(next.profileDir)
        if (
          !next.subject ||
          grant.identity?.subject !== next.subject ||
          next.profileDir !== paths.antigravityProfileDir(data, next.id)
        ) {
          throw new Error('Antigravity login changed before saving.')
        }
        await transaction((state) => {
          if (
            state.revision !== start.revision ||
            !isDeepStrictEqual(account(state, next.id), prior)
          ) {
            throw new Error('Antigravity accounts changed.')
          }
          const old = state.accounts.find((a) => a.id === next.id)
          const now = Date.now()
          const saved = row.parse({
            ...next,
            authMethod: grant.authMethod,
            grant: profileGrant(grant.refreshToken),
            createdAt: old?.createdAt ?? now,
            updatedAt: Math.max(now, (old?.updatedAt ?? 0) + 1)
          })
          if (old) {
            Object.assign(old, saved)
          } else {
            state.accounts.push(saved)
            state.selectedAccountId = next.id
          }
        })
      }
    }
  }
  const select = (id: string | null) =>
    transaction((state) => {
      if (id !== null && !state.accounts.some((a) => a.id === id && !a.needsReauth)) {
        throw new Error('Sign in again to use this Antigravity account.')
      }
      state.selectedAccountId = id
    })
  return { read, login, select, rebuildPointer: () => transaction() }
}

export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const current = selectedRow(state)
  const active = current && !current.needsReauth ? current : null
  return {
    accounts: state.accounts.map(({ grant: _grant, ...summary }) => summary),
    selectedAccountId: state.selectedAccountId,
    activeAccountId: active?.id ?? null,
    currentAccount: active
      ? {
          email: active.email,
          subject: active.subject,
          authMethod: active.authMethod,
          identityKnown: !!active.subject
        }
      : null
  }
}
