import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import { seedInstallationId } from '../antigravity-installation-id'
import {
  antigravityTokenFileForSlot,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  writeUnifiedSessionFlag
} from '../native-credential-slot'
import { privateFile } from './antigravity-history-destination'
import { profileCredential } from './antigravity-profile-credential'
import { antigravityProfileAppDataDir, profileDirectoryIdentity } from './antigravity-profile-paths'

async function contents(path: string) {
  const file = await privateFile(path)
  return file ? readBoundedUserFile(path, file) : null
}

export async function copyProfileLogin(
  profile: string,
  target: string,
  assertCurrent?: () => void,
  expected?: string
) {
  const app = antigravityProfileAppDataDir(profile)
  const identity = await profileDirectoryIdentity(target)
  if ((expected && identity !== expected) || identity === (await profileDirectoryIdentity(app))) {
    throw new Error('Antigravity needs a separate login copy')
  }
  await withFileTransactionLock(profile, async () => {
    const credential = await profileCredential(profile)
    const check = async () => {
      assertCurrent?.()
      if (identity !== (await profileDirectoryIdentity(target))) {
        throw new Error('Antigravity slot changed')
      }
      await credential.assertCurrent()
      return true
    }
    const id = join(app, 'installation_id')
    await seedInstallationId(id)
    const bytes = await contents(id)
    if (!bytes || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(bytes.toString().trim())) {
      throw new Error('Invalid Antigravity installation ID')
    }
    await writeCredentialFileAtomic(join(target, 'installation_id'), bytes, check, true)
    const token = join(target, basename(credential.path))
    const marker = join(target, ANTIGRAVITY_UNIFIED_SESSION_FILE)
    const previous = await contents(token)
    const selected = await privateFile(marker)
    const { unified } = credential.login
    const mcp = 'mcp_oauth_tokens.json'
    const dest = join(target, mcp)
    const oauth = (await privateFile(dest)) ? null : await contents(join(app, mcp))
    let switched = false
    let published = false
    try {
      if (oauth) {
        await writeCredentialFileAtomic(dest, oauth, check, true)
      }
      published = await writeCredentialFileAtomic(
        token,
        Buffer.from(credential.login.contents),
        check,
        true
      )
      await check()
      if (unified && !selected) {
        await writeUnifiedSessionFlag(marker)
      }
      if (!unified && selected) {
        await rm(marker)
      }
      switched = Boolean(selected) !== unified
      await check()
      await rm(join(target, antigravityTokenFileForSlot(unified ? 'legacy' : 'unified')), {
        force: true
      })
    } catch (error) {
      if (identity === (await profileDirectoryIdentity(target))) {
        if (switched) {
          await (selected ? writeUnifiedSessionFlag(marker) : rm(marker, { force: true }))
        }
        if (published) {
          await (previous
            ? writeCredentialFileAtomic(token, previous, undefined, true)
            : rm(token, { force: true }))
        }
        if (oauth) {
          await rm(dest, { force: true })
        }
      }
      throw error
    }
  })
}
