import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, normalize } from 'node:path'
import { runProcess } from '@orca/process-host'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitExecOptions, type GitWorktreeExecOptions } from '../worktree-operation-options'
import { discardPreparedWorktree } from './worktree-preparation-discard'

const MAX_COW_TEMPLATES = 4
const COW_TEMPLATE_IDLE_TTL_MS = 30 * 60_000
const COW_INELIGIBLE_TTL_MS = 30 * 60_000
const COW_INELIGIBLE_CACHE_MAX = 128

let machineIdentityPromise: Promise<string | null> | null = null

/** Async machine identity matching profile-state ownership locks without blocking the main thread. */
export function readCowTemplateMachineIdentity(): Promise<string | null> {
  machineIdentityPromise ??= (async (): Promise<string | null> => {
    try {
      if (process.platform === 'linux') {
        const value = (await readFile('/etc/machine-id', 'utf8')).trim()
        return /^[a-f0-9]{32}$/.test(value) && !/^0+$/.test(value) ? value : null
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
        return value &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value) &&
          !/^[0-]+$/u.test(value)
          ? value
          : null
      }
    } catch {
      // Missing identity cannot prove ownership across reboot.
    }
    return null
  })()
  return machineIdentityPromise
}

const CHECKOUT_CONFIG_REGEXP =
  '^(core\\.(autocrlf|eol|safecrlf|filemode|symlinks|sparsecheckout|sparsecheckoutcone|splitindex|longpaths|precomposeunicode|ignorecase|protecthfs|protectntfs|attributesfile)|extensions\\.worktreeconfig|filter\\..+\\.(smudge|clean|process|required))$'
const CONFIG_FINGERPRINT_TIMEOUT_MS = 5_000

export type CowTemplateEntry = {
  key: string
  repoPath: string
  repoPathKey: string
  workspaceRoot: string
  templatePath: string
  gitDir: string
  commonDir: string
  configFingerprint: string | null
  lockPath: string
  lockReason: string
  headOid: string
  hashLen: 20 | 32
  activeCloners: number
  retired: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
  idleResolvers: (() => void)[]
  ready: Promise<boolean>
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

/** Fingerprint effective checkout/filter config across local, global, system, includes, and external attributes. */
export async function readEffectiveCheckoutConfigFingerprint(
  repoPath: string,
  commonDir: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | null> {
  let configText = ''
  try {
    const result = await gitExecFileAsync(
      ['config', '--get-regexp', '--null', CHECKOUT_CONFIG_REGEXP],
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
    if ((error as { code?: unknown }).code !== 1) {
      return null
    }
  }
  const configuredAttributesFile = extractLastConfigValue(configText, 'core.attributesfile')
  const globalAttributesPath =
    configuredAttributesFile !== null
      ? configuredAttributesFile
        ? expandHomePath(configuredAttributesFile)
        : null
      : resolveDefaultGlobalAttributesPath()
  const [repoInfoAttrToken, globalAttrToken] = await Promise.all([
    statToken(join(commonDir, 'info', 'attributes')),
    globalAttributesPath ? statToken(globalAttributesPath) : Promise.resolve('disabled')
  ])
  return `${configText}\0repo-info-attr=${repoInfoAttrToken}\0global-attr=${globalAttrToken}`
}

export const cowTemplates = new Map<string, CowTemplateEntry>()
const cowIneligibleUntil = new Map<string, number>()

export function cowTemplatePathKey(value: string): string {
  return normalize(value)
}

export function cowTemplateKey(repoPath: string, workspaceRoot: string): string {
  return `${cowTemplatePathKey(repoPath)}\0${cowTemplatePathKey(workspaceRoot)}`
}

export function isCowTemplateMarkedIneligible(key: string): boolean {
  const expiresAt = cowIneligibleUntil.get(key)
  if (expiresAt === undefined) {
    return false
  }
  if (expiresAt <= Date.now()) {
    cowIneligibleUntil.delete(key)
    return false
  }
  return true
}

export function markCowTemplateIneligible(key: string): void {
  cowIneligibleUntil.delete(key)
  cowIneligibleUntil.set(key, Date.now() + COW_INELIGIBLE_TTL_MS)
  while (cowIneligibleUntil.size > COW_INELIGIBLE_CACHE_MAX) {
    const oldest = cowIneligibleUntil.keys().next()
    if (oldest.done) {
      break
    }
    cowIneligibleUntil.delete(oldest.value)
  }
}

export function clearCowTemplateIdleTimer(entry: CowTemplateEntry): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = null
  }
}

export function scheduleCowTemplateIdleEviction(entry: CowTemplateEntry): void {
  clearCowTemplateIdleTimer(entry)
  if (entry.retired || !entry.headOid) {
    return
  }
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = null
    if (!entry.retired && entry.activeCloners === 0) {
      void discardCowTemplateEntry(entry)
    }
  }, COW_TEMPLATE_IDLE_TTL_MS)
  entry.idleTimer.unref?.()
}

function waitForIdleCloners(entry: CowTemplateEntry): Promise<void> {
  if (entry.activeCloners === 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    entry.idleResolvers.push(resolve)
  })
}

export function releaseCowTemplateCloner(entry: CowTemplateEntry): void {
  entry.activeCloners = Math.max(0, entry.activeCloners - 1)
  if (entry.activeCloners === 0) {
    if (entry.idleResolvers.length > 0) {
      const waiters = entry.idleResolvers.splice(0)
      for (const resolve of waiters) {
        resolve()
      }
    }
    scheduleCowTemplateIdleEviction(entry)
  }
}

export async function discardCowTemplateEntry(entry: CowTemplateEntry): Promise<void> {
  entry.retired = true
  clearCowTemplateIdleTimer(entry)
  if (cowTemplates.get(entry.key) === entry) {
    cowTemplates.delete(entry.key)
  }
  await entry.ready.catch(() => {})
  await waitForIdleCloners(entry)
  if (!entry.lockPath) {
    return
  }
  await discardPreparedWorktree(
    entry.repoPath,
    entry.templatePath,
    { admissionTier: 'background' },
    entry.lockReason,
    entry.lockPath
  ).catch(() => {})
}

export function evictOverflowCowTemplates(protectedKey: string): void {
  while (cowTemplates.size > MAX_COW_TEMPLATES) {
    const oldest = cowTemplates.keys().next()
    if (oldest.done || oldest.value === protectedKey) {
      break
    }
    const victim = cowTemplates.get(oldest.value)
    if (victim) {
      cowTemplates.delete(oldest.value)
      void discardCowTemplateEntry(victim)
    }
  }
}

/** Return a ready, locked CoW template for (repoPath, workspaceRoot) without blocking to build one. */
export function getReadyCowTemplate(
  repoPath: string,
  workspaceRoot: string
): CowTemplateEntry | null {
  const key = cowTemplateKey(repoPath, workspaceRoot)
  if (isCowTemplateMarkedIneligible(key)) {
    return null
  }
  const entry = cowTemplates.get(key)
  if (!entry || entry.retired || !entry.headOid || !entry.lockPath) {
    return null
  }
  // Touch LRU order.
  cowTemplates.delete(key)
  cowTemplates.set(key, entry)
  return entry
}

export async function discardCowTemplatesForRepo(repoPathKey: string): Promise<void> {
  const normalized = cowTemplatePathKey(repoPathKey)
  for (const key of cowIneligibleUntil.keys()) {
    if (key.startsWith(`${normalized}\0`)) {
      cowIneligibleUntil.delete(key)
    }
  }
  const matching = [...cowTemplates.values()].filter((entry) => entry.repoPathKey === normalized)
  await Promise.allSettled(matching.map((entry) => discardCowTemplateEntry(entry)))
}

export async function _resetCowTemplatesForTests(): Promise<void> {
  const all = [...cowTemplates.values()]
  cowTemplates.clear()
  cowIneligibleUntil.clear()
  await Promise.allSettled(all.map((entry) => discardCowTemplateEntry(entry)))
}
