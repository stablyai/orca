import { homedir } from 'node:os'
import { linkMcpLogin, mcpLogin } from './agy-mcp-login'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import { seedInstallationId } from '../antigravity-installation-id'
import * as slot from '../native-credential-slot'
import { privateFile } from './antigravity-history-destination'
import { profileCredential } from './antigravity-profile-credential'
import { antigravityProfileAppDataDir, profileDirectoryIdentity } from './antigravity-profile-paths'

const contents = async (path: string) => {
  const file = await privateFile(path)
  return file ? readBoundedUserFile(path, file) : null
}
const write = (p: string, data: Buffer, guard?: () => Promise<boolean>) =>
  writeCredentialFileAtomic(p, data, guard, true)
const drop = (p: string) => rm(p, { force: true })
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
    await write(join(target, 'installation_id'), bytes, check)
    const token = join(target, basename(credential.path))
    const marker = join(target, slot.ANTIGRAVITY_UNIFIED_SESSION_FILE)
    const [previous, selected] = [await contents(token), await privateFile(marker)]
    const { unified } = credential.login
    const dest = join(target, mcpLogin)
    const windows = process.platform === 'win32'
    const oauth = windows && !(await privateFile(dest)) && (await contents(join(app, mcpLogin)))
    let linked = false
    let switched = false
    let published = false
    try {
      if (!windows) {
        await linkMcpLogin(homedir(), app, check)
        linked = await linkMcpLogin(homedir(), target, check)
      } else if (oauth) {
        await write(dest, oauth, check)
      }
      published = await write(token, Buffer.from(credential.login.contents), check)
      await check()
      if (Boolean(selected) !== unified) {
        await (unified ? slot.writeUnifiedSessionFlag(marker) : rm(marker))
        switched = true
      }
      await check()
      await drop(join(target, slot.antigravityTokenFileForSlot(unified ? 'legacy' : 'unified')))
    } catch (error) {
      if (identity === (await profileDirectoryIdentity(target))) {
        await (switched ? (selected ? slot.writeUnifiedSessionFlag(marker) : drop(marker)) : null)
        await (published ? (previous ? write(token, previous) : drop(token)) : null)
        await (linked || oauth ? drop(dest) : null)
      }
      throw error
    }
  })
}
