import { readFile } from 'node:fs/promises'
import { normalize } from 'node:path'
import { runProcess } from '@orca/process-host'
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

const CHECKOUT_CORE_CONFIG_KEYS = new Set([
  'autocrlf',
  'eol',
  'safecrlf',
  'filemode',
  'symlinks',
  'sparsecheckout',
  'sparsecheckoutcone',
  'splitindex',
  'longpaths',
  'precomposeunicode',
  'ignorecase',
  'protecthfs',
  'protectntfs'
])

export type CowTemplateEntry = {
  key: string
  repoPath: string
  repoPathKey: string
  workspaceRoot: string
  templatePath: string
  gitDir: string
  configPath: string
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

const FILTER_DRIVER_CONFIG_KEYS = new Set(['smudge', 'clean', 'process', 'required'])

/** Fingerprint only checkout-affecting config so per-branch lineage writes never churn templates. */
export async function readRepoConfigFingerprint(configPath: string): Promise<string | null> {
  try {
    const raw = await readFile(configPath, 'utf8')
    let section = ''
    const entries: string[] = []
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith(';')) {
        continue
      }
      if (line.startsWith('[')) {
        const close = line.indexOf(']')
        if (close > 1) {
          section = line.slice(1, close).trim().toLowerCase()
          if (section.startsWith('filter ')) {
            entries.push(section)
          }
        }
        continue
      }
      const isCore = section === 'core'
      const isFilter = section.startsWith('filter ')
      if (!isCore && !isFilter) {
        continue
      }
      const eq = line.indexOf('=')
      if (eq === -1) {
        continue
      }
      const key = line.slice(0, eq).trim().toLowerCase()
      if (isCore ? !CHECKOUT_CORE_CONFIG_KEYS.has(key) : !FILTER_DRIVER_CONFIG_KEYS.has(key)) {
        continue
      }
      const value = line.slice(eq + 1).trim()
      entries.push(`${section}.${key}=${isCore ? value.toLowerCase() : value}`)
    }
    return entries.join('\n')
  } catch {
    return null
  }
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
