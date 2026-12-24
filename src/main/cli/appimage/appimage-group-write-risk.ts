import { chmod, lstat, readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { hasErrorCode } from '../../../shared/errors/errno-code'

const SSSD_SOCKET = '/var/lib/sss/pipes/nss'
const LOOKUP_TIMEOUT_MS = 5_000

async function readLookup(program: string, args: string[]): Promise<string> {
  const result = await runProcess({ program, args, timeoutMs: LOOKUP_TIMEOUT_MS })
  if (result.code !== 0 || result.outputTruncated) {
    throw new Error(`${program} could not list who has access`)
  }
  return result.stdout
}

async function isSssdRunning(): Promise<boolean> {
  try {
    await lstat(SSSD_SOCKET)
    return true
  } catch (error) {
    return !hasErrorCode(error, 'ENOENT')
  }
}

// Network directories such as LDAP do not list every member, so getent cannot prove a group private there.
async function hasUnlistedAccounts(): Promise<boolean> {
  const config = await readFile('/etc/nsswitch.conf', 'utf8')
  const sources = [...config.matchAll(/^\s*(?:passwd|group|initgroups)\s*:([^#\n]*)/gm)].flatMap(
    ([, services]) => services.replace(/\[[^\]]*\]/g, ' ').match(/\S+/g) ?? []
  )
  const remote = sources.filter((source) => source !== 'files' && source !== 'systemd')
  // Ubuntu desktop lists sss even when no directory is set up.
  return remote.some((source) => source !== 'sss') || (remote.length > 0 && (await isSssdRunning()))
}

/** Whether `uid` is the only account that holds `gid`, given `getent passwd` and `getent group`. */
export function isPrivateGroup(uid: number, gid: number, passwd: string, group: string): boolean {
  const accounts = passwd.split('\n').map((line) => line.split(':'))
  const own = accounts.filter((fields) => fields[2] === String(uid))
  const ownNames = new Set(own.map(([name]) => name))
  const members = group
    .split('\n')
    .map((line) => line.split(':'))
    .filter((fields) => fields[2] === String(gid))
    .flatMap((fields) => (fields[3] ?? '').split(',').filter(Boolean))
  return (
    own.some((fields) => fields[3] === String(gid)) &&
    accounts.every((fields) => fields[3] !== String(gid) || fields[2] === String(uid)) &&
    members.every((name) => ownNames.has(name))
  )
}

/** Why another user could write to these group-writable directories; null when only this user can. */
export async function findGroupWriteRisk(paths: string[]): Promise<string | null> {
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  if (uid === undefined || gid === undefined) {
    return 'file ownership is unavailable'
  }
  for (const path of paths) {
    const entry = await lstat(path)
    if (
      !entry.isDirectory() ||
      entry.uid !== uid ||
      entry.gid !== gid ||
      (entry.mode & 0o002) !== 0
    ) {
      return `${path} is writable by other users (mode ${(entry.mode & 0o7777).toString(8)})`
    }
  }
  const subject = `${paths.join(', ')} can be written by group ${gid}`
  const [unlisted, passwd, group, acl] = await Promise.all([
    hasUnlistedAccounts(),
    readLookup('getent', ['passwd']),
    readLookup('getent', ['group']),
    // A named ACL user hides behind the group bits; --skip-base prints only directories that have one.
    readLookup('getfacl', ['--absolute-names', '--skip-base', '--', ...paths])
  ])
  if (unlisted) {
    return `${subject}, and a network directory may add members`
  }
  if (!isPrivateGroup(uid, gid, passwd, group)) {
    return `${subject}, which has other members`
  }
  return acl.trim() ? `${subject}, and an ACL gives other accounts access` : null
}

/** Makes Orca's own cache directory private, unless another user may already have changed it. */
export async function tightenGroupWritableCache(cachePath: string): Promise<string | null> {
  const risk = await findGroupWriteRisk([cachePath])
  if (!risk) {
    await chmod(cachePath, 0o700)
  }
  return risk
}
