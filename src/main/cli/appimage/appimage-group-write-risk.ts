import type { BigIntStats } from 'node:fs'
import { chmod, lstat, readFile, stat } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { hasErrorCode } from '../../../shared/errors/errno-code'
import { whenSpawnWorkerReady } from '../../worker-thread-child-process/worker-thread-child-process'

const SSSD_SOCKET = '/var/lib/sss/pipes/nss'
const NSS_CONFIG = '/etc/nsswitch.conf'
const ACCOUNT_FILES = ['/etc/passwd', '/etc/group', NSS_CONFIG]
const LOOKUP_TIMEOUT_MS = 5_000

type Risk = string | null
type Subject = { name: string; version: string }

const acceptedChecks = new Map<string, { version: string; risk: Promise<Risk> }>()

function versionOf({ dev, ino, ctimeNs, mode, uid, gid }: BigIntStats): string {
  return [dev, ino, ctimeNs, mode, uid, gid].join(':')
}

/** Checks only the subjects that changed since they were last accepted, and shares a check that is still running. */
async function checkChanged(
  subjects: Subject[],
  check: (names: string[]) => Promise<Risk>
): Promise<Risk> {
  const risks: Promise<Risk>[] = []
  const changed: Subject[] = []
  for (const subject of subjects) {
    const accepted = acceptedChecks.get(subject.name)
    if (accepted?.version === subject.version) {
      risks.push(accepted.risk)
    } else {
      changed.push(subject)
    }
  }
  if (changed.length > 0) {
    const risk = check(changed.map(({ name }) => name))
    risks.push(risk)
    for (const { name, version } of changed) {
      const entry = { version, risk }
      acceptedChecks.set(name, entry)
      const forget = (): void => {
        if (acceptedChecks.get(name) === entry) {
          acceptedChecks.delete(name)
        }
      }
      risk.then((found) => found && forget(), forget)
    }
  }
  return (await Promise.all(risks)).find((risk) => risk) ?? null
}

async function readLookup(program: string, args: string[]): Promise<string> {
  // Forking a large main process blocks it, so wait for the worker that runProcess would otherwise skip while it boots.
  await withTimeout(whenSpawnWorkerReady(), LOOKUP_TIMEOUT_MS, false)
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
async function hasUnlistedAccounts(sssdRunning: boolean): Promise<boolean> {
  const config = await readFile(NSS_CONFIG, 'utf8')
  const sources = [...config.matchAll(/^\s*(?:passwd|group|initgroups)\s*:([^#\n]*)/gm)].flatMap(
    ([, services]) => services.replace(/\[[^\]]*\]/g, ' ').match(/\S+/g) ?? []
  )
  const remote = sources.filter((source) => source !== 'files' && source !== 'systemd')
  // Ubuntu desktop lists sss even when no directory is set up.
  return remote.some((source) => source !== 'sss') || (remote.length > 0 && sssdRunning)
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

async function findGroupMemberRisk(uid: number, gid: number): Promise<Risk> {
  // Taken before the lookups, so a change while they run is checked again.
  const [sssdRunning, ...files] = await Promise.all([
    isSssdRunning(),
    ...ACCOUNT_FILES.map((path) => stat(path, { bigint: true }))
  ])
  const version = [sssdRunning, ...files.map(versionOf)].join()
  return checkChanged([{ name: 'accounts', version }], async () => {
    if (await hasUnlistedAccounts(sssdRunning)) {
      return `group ${gid} can write to them, and a network directory may add members`
    }
    const [passwd, group] = await Promise.all([
      readLookup('getent', ['passwd']),
      readLookup('getent', ['group'])
    ])
    return isPrivateGroup(uid, gid, passwd, group)
      ? null
      : `group ${gid} can write to them and has other members`
  })
}

async function findAclRisk(paths: string[]): Promise<Risk> {
  // A named ACL user hides behind the group bits; --skip-base prints only directories that have one.
  const acl = await readLookup('getfacl', ['--absolute-names', '--skip-base', '--', ...paths])
  return acl.trim() ? 'an ACL gives other accounts access' : null
}

/** Why another user could write to these group-writable directories; null when only this user can. */
export async function findGroupWriteRisk(paths: string[]): Promise<Risk> {
  if (paths.length === 0) {
    return null
  }
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  if (uid === undefined || gid === undefined) {
    return 'file ownership is unavailable'
  }
  const directories: Subject[] = []
  for (const path of paths) {
    const entry = await lstat(path, { bigint: true })
    if (
      !entry.isDirectory() ||
      entry.uid !== BigInt(uid) ||
      entry.gid !== BigInt(gid) ||
      (entry.mode & 0o002n) !== 0n
    ) {
      return `${path} is writable by other users (mode ${(entry.mode & 0o7777n).toString(8)})`
    }
    directories.push({ name: path, version: versionOf(entry) })
  }
  const risk =
    (await findGroupMemberRisk(uid, gid)) ?? (await checkChanged(directories, findAclRisk))
  return risk && `${paths.join(', ')}: ${risk}`
}

/** Makes Orca's own cache directory private, unless another user may already have changed it. */
export async function tightenGroupWritableCache(
  cachePath: string,
  groupWritableParents: string[] = []
): Promise<Risk> {
  const risk = await findGroupWriteRisk([...groupWritableParents, cachePath])
  if (!risk) {
    await chmod(cachePath, 0o700)
  }
  return risk
}
