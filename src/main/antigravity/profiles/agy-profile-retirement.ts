import { readdir, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { antigravitySessionSlotsRoot } from '../agy-stranded-login'
import { ANTIGRAVITY_LAUNCH_GATE } from '../antigravity-chat-account'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateEntry } from '../antigravity-private-file'
import { isAgyLoginArtifactFileName } from '../native-credential-slot'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { profileAccounts, type ProfileAccounts } from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'

function idle(id: string) {
  if (AGY_HOST_SELECTION.hasTrackedProcess(id)) {
    throw new Error('Close running Antigravity sessions before removing this account.')
  }
}

// Walk only known auth locations. Conversation databases, brain files and shared links stay put.
async function scrub(data: string, name: string, identity: string) {
  const root = paths.antigravityProfilesRoot(data)
  const profile = join(root, name)
  const device = (await stat(root, { bigint: true })).dev
  const visit = async (parts: string[], kind: 'slots' | 'app' | 'cache' | 'stage') => {
    const pinned = await openPinnedSubdirectory(data, [basename(root), name, ...parts], {
      create: false,
      rejectLinks: true
    })
    if (!pinned) {
      return
    }
    try {
      const held = await stat(pinned.dirPath, { bigint: true })
      const check = async () => {
        const current = await privateEntry(join(profile, ...parts))
        await pinned.assertStillContained()
        if (
          (await paths.profileDirectoryIdentity(profile)) !== identity ||
          held.dev !== device ||
          current?.dev !== device ||
          current.ino !== held.ino
        ) {
          throw new Error('Antigravity profile changed.')
        }
      }
      await check()
      for (const entry of await readdir(pinned.dirPath, { withFileTypes: true })) {
        const file = entry.name
        if (kind === 'slots') {
          if (entry.isDirectory() || entry.isSymbolicLink()) {
            await visit([...parts, file], 'app')
          }
        } else if (kind === 'app' && file === 'cache') {
          await visit([...parts, file], 'cache')
        } else if (
          (kind === 'app' && file === '.orca-credential-switch') ||
          (kind === 'stage' && parts.length === 2 && file === 'archive')
        ) {
          await visit([...parts, file], 'stage')
        } else if (
          kind === 'cache'
            ? file === 'acp-auth-state.json'
            : isAgyLoginArtifactFileName(file) ||
              file === 'mcp_oauth_tokens.json' ||
              (kind === 'stage' && /^antigravity-oauth-token(?:-unified)?\./.test(file))
        ) {
          await check()
          await unlink(join(pinned.dirPath, file))
        }
      }
    } finally {
      await pinned.close()
    }
  }
  await visit([paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME], 'app')
  await visit([basename(antigravitySessionSlotsRoot(profile))], 'slots')
}

export function removeProfile(id: string) {
  const data = getProfileUserDataPath()
  const store = profileAccounts(data)
  const dir = paths.antigravityProfileDir(data, id)
  const root = paths.antigravityProfilesRoot(data)
  const remove = (identity?: string) =>
    store.edit((state) => {
      idle(id)
      const row = state.byId.get(id)
      if (!row?.needsReauth || row.retiring !== identity) {
        throw new Error('Antigravity account changed.')
      }
      return {
        accounts: state.accounts.filter((a) => a.id !== id),
        selectedAccountId: state.selectedAccountId === id ? null : state.selectedAccountId
      }
    })
  const retire = async () => {
    const row = (await store.read()).byId.get(id)
    if (row?.needsReauth && !row.retiring && !(await privateEntry(dir))) {
      return remove()
    }
    await paths.requireAntigravityProfile(data, id, homedir())
    const identity = await paths.profileDirectoryIdentity(dir)
    return withCredentialLock(dir, async () => {
      await paths.assertCommitted(dir)
      if (identity !== (await paths.profileDirectoryIdentity(dir))) {
        throw new Error('Antigravity profile changed.')
      }
      await store.edit((state) => {
        idle(id)
        const current = state.byId.get(id)
        if (!current || (current.retiring && current.retiring !== identity)) {
          throw new Error('Antigravity account changed.')
        }
        if (current.retiring) {
          return
        }
        return {
          accounts: state.accounts.map((a) =>
            a === current ? { ...a, needsReauth: true, retiring: identity } : a
          ),
          selectedAccountId: state.selectedAccountId === id ? null : state.selectedAccountId
        }
      })
      idle(id)
      await scrub(data, id, identity)
      return remove(identity)
    })
  }
  return ANTIGRAVITY_LAUNCH_GATE.run(
    async () => idle(id),
    () => paths.withAntigravityProfileLock(dir, () => withProfileLock(root, dir, retire)),
    { stopRetained: false }
  )
}

let scanned: string | undefined
export async function recoverRetirements(state: ProfileAccounts) {
  const data = getProfileUserDataPath()
  for (const row of state.accounts) {
    if (row.retiring) {
      await removeProfile(row.id)
    }
  }
  const root = paths.antigravityProfilesRoot(data)
  if (scanned === root) {
    return
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && /^\.removed-[\da-f-]{36}$/i.test(entry.name)) {
      await scrub(data, entry.name, await paths.profileDirectoryIdentity(join(root, entry.name)))
    }
  }
  scanned = root
}
