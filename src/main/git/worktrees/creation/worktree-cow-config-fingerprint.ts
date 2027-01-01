import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  peekProfileStateAccessMachineIdentity,
  seedProfileStateAccessMachineIdentity
} from '../../../persistence/profile-state/access/profile-state-access-identity'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { resolveGitCommonDir } from '../sparse-checkout/worktree-sparse-state'
import {
  getErrorCode,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

// Git keeps the format of a copied index even when a fresh checkout would use a different one.
const CHECKOUT_CONFIG_REGEXP =
  '^(core\\.(autocrlf|eol|safecrlf|filemode|symlinks|sparsecheckout|sparsecheckoutcone|splitindex|longpaths|precomposeunicode|ignorecase|protecthfs|protectntfs|attributesfile)|index\\.(version|skiphash)|feature\\.manyfiles|extensions\\.worktreeconfig|filter\\..+\\.(smudge|clean|process|required))$'
const CONFIG_FINGERPRINT_TIMEOUT_MS = 5_000

let machineIdentityInFlight: Promise<string | null> | null = null

/** Async machine identity shared with profile-state ownership locks without blocking the main thread. */
export function readCowTemplateMachineIdentity(): Promise<string | null> {
  const existing = peekProfileStateAccessMachineIdentity()
  if (existing) {
    return Promise.resolve(existing)
  }
  machineIdentityInFlight ??= (async (): Promise<string | null> => {
    try {
      if (process.platform === 'linux') {
        const value = (await readFile('/etc/machine-id', 'utf8')).trim()
        if (/^[a-f0-9]{32}$/.test(value) && !/^0+$/.test(value)) {
          seedProfileStateAccessMachineIdentity(value)
          return value
        }
        return null
      }
      if (process.platform === 'darwin') {
        const result = await runProcess({
          program: '/usr/sbin/ioreg',
          args: ['-rd1', '-c', 'IOPlatformExpertDevice'],
          timeoutMs: 1_000,
          maxOutputBytes: 64 * 1024
        })
        if (result.code !== 0) {
          return null
        }
        const value = /"IOPlatformUUID"\s*=\s*"([^"]*)"/u.exec(result.stdout)?.[1]?.toLowerCase()
        if (
          value &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value) &&
          !/^[0-]+$/u.test(value)
        ) {
          seedProfileStateAccessMachineIdentity(value)
          return value
        }
      }
    } catch {
      // Missing identity cannot prove ownership across reboot.
    }
    return null
  })().finally(() => {
    machineIdentityInFlight = null
  })
  return machineIdentityInFlight
}

/** Short filename-safe tag for machine-scoped staging directories. */
export function hashMachineIdentityTag(machineIdentity: string | null): string | null {
  if (!machineIdentity) {
    return null
  }
  return createHash('sha256').update(machineIdentity).digest('hex').slice(0, 16)
}

async function statToken(filePath: string): Promise<string> {
  try {
    const info = await stat(filePath)
    return `${info.mtimeMs}:${info.size}:${info.ino}`
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'err'
  }
}

function expandHomePath(filePath: string): string {
  if (filePath === '~') {
    return homedir()
  }
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return join(homedir(), filePath.slice(2))
  }
  return filePath
}

function resolveDefaultGlobalAttributesPath(): string {
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim()
  return xdgConfigHome
    ? join(xdgConfigHome, 'git', 'attributes')
    : join(homedir(), '.config', 'git', 'attributes')
}

function extractLastConfigValue(nulOutput: string, targetKey: string): string | null {
  let value: string | null = null
  for (const entry of nulOutput.split('\0')) {
    if (!entry) {
      continue
    }
    const nl = entry.indexOf('\n')
    const key = (nl === -1 ? entry : entry.slice(0, nl)).toLowerCase()
    if (key === targetKey) {
      value = nl === -1 ? '' : entry.slice(nl + 1)
    }
  }
  return value
}

// A bare key enables sparse checkout. Accept only an absent key or an explicit false value.
export function isFullCheckoutFingerprint(fingerprint: string): boolean {
  const sparse = extractLastConfigValue(fingerprint, 'core.sparsecheckout')
  return sparse === null || /^(false|no|off|0)$/i.test(sparse)
}

/** A detached checkout cannot stand in for a branch that may load different Git config. */
export async function hasBranchConditionalConfigInclude(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      ['config', '--includes', '--name-only', '--get-regexp', '^includeif\\.onbranch:.*\\.path$'],
      {
        ...gitExecOptions(worktreePath, options),
        timeout: CONFIG_FINGERPRINT_TIMEOUT_MS
      }
    )
    return true
  } catch (error) {
    options.signal?.throwIfAborted()
    // Git exits 1 when no key matches; other failures are not evidence either way.
    if (getErrorCode(error) !== '1') {
      throw error
    }
    return false
  }
}

/**
 * Fingerprint effective checkout/filter config across local, global, system, includes, and external attributes.
 * Reads through `gitDir` so `includeIf.onbranch` and worktree config resolve for that worktree's HEAD.
 */
export async function readEffectiveCheckoutConfigFingerprint(
  repoPath: string,
  commonDir: string,
  gitDir: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | null> {
  let configText = ''
  try {
    const result = await gitExecFileAsync(
      ['--git-dir', gitDir, 'config', '--get-regexp', '--null', CHECKOUT_CONFIG_REGEXP],
      {
        ...gitExecOptions(repoPath, options),
        timeout: CONFIG_FINGERPRINT_TIMEOUT_MS
      }
    )
    configText = result.stdout
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    // Exit 1 means no matching keys; any other failure fails closed so stale templates are not trusted.
    if (getErrorCode(error) !== '1') {
      return null
    }
  }
  const configuredAttributesFile = extractLastConfigValue(configText, 'core.attributesfile')
  const globalAttributesPath =
    configuredAttributesFile !== null
      ? configuredAttributesFile
        ? resolve(repoPath, expandHomePath(configuredAttributesFile))
        : null
      : resolveDefaultGlobalAttributesPath()
  const [repoInfoAttrToken, globalAttrToken] = await Promise.all([
    statToken(join(commonDir, 'info', 'attributes')),
    globalAttributesPath ? statToken(globalAttributesPath) : Promise.resolve('disabled')
  ])
  return `${configText}\0repo-info-attr=${repoInfoAttrToken}\0global-attr=${globalAttrToken}`
}

/** The same settings as seen from a prepared checkout, to compare when it becomes a workspace. */
export async function readPreparedCheckoutConfig(
  preparedPath: string,
  lockPath: string,
  options: GitWorktreeExecOptions
): Promise<string | null> {
  const gitDir = dirname(lockPath)
  return readEffectiveCheckoutConfigFingerprint(
    preparedPath,
    await resolveGitCommonDir(gitDir),
    gitDir,
    options
  )
}
