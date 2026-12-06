import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import { routeLocalGitOptions } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { runCoalescedProbe, type CoalescedProbes } from '../../git/remotes/coalesced-probe'
import type { GitHubRepoContext } from './github-repository-identity'
import {
  gitConfigEnvSignatureKey,
  normalizeConfigPathKey,
  readConfigFileSignatureEntry,
  resolveEffectiveLocalGitConfigRoots,
  resolveGitHomeConfigPath,
  type ConfigFileStats
} from './local-git-config-signature-files'

type CachedConfigIncludes = ConfigFileStats & { paths: readonly string[]; onBranch: boolean }

// A dead mount can stall stat before the bounded Git probe; missing signatures use shorter cache lifetimes.
const CONFIG_SIGNATURE_DEADLINE_MS = 2_000
const localGitConfigSignatureInFlight: CoalescedProbes<string | undefined> = new Map()
const cachedConfigIncludes = new BoundedMap<string, CachedConfigIncludes>({ maxEntries: 64 })

export async function readLocalGitConfigSignature(
  context: GitHubRepoContext
): Promise<string | undefined> {
  if (context.connectionId || context.wslDistro) {
    // Remote runtimes have separate cache keys; this signature covers host filesystem config only.
    return undefined
  }
  const routeInput: { cwd: string; wslDistro?: string } = { cwd: context.repoPath }
  const routed = routeLocalGitOptions(routeInput)
  if (routed.wslDistro || wslDistroForCommand(context.repoPath)) {
    return undefined
  }
  // Deadline only the caller: keep the in-flight read shared so a hung mount cannot accumulate more reads.
  const inFlightKey = `${context.repoPath}\0${gitConfigEnvSignatureKey()}`
  return withConfigSignatureDeadline(
    runCoalescedProbe(localGitConfigSignatureInFlight, inFlightKey, () =>
      readUncachedLocalGitConfigSignature(context.repoPath)
    )
  )
}

function withConfigSignatureDeadline(
  read: Promise<string | undefined>
): Promise<string | undefined> {
  return new Promise((settle) => {
    const timer = setTimeout(() => settle(undefined), CONFIG_SIGNATURE_DEADLINE_MS)
    if (typeof timer === 'object' && 'unref' in timer) {
      timer.unref()
    }
    void read.then(
      (signature) => {
        clearTimeout(timer)
        settle(signature)
      },
      () => {
        clearTimeout(timer)
        settle(undefined)
      }
    )
  })
}

async function readUncachedLocalGitConfigSignature(repoPath: string): Promise<string | undefined> {
  const roots = await resolveEffectiveLocalGitConfigRoots(repoPath)
  if (!roots) {
    return undefined
  }
  let branchRead: Promise<string> | undefined
  const readBranch = (): Promise<string> => {
    branchRead ??= readBranchSignature(roots.headPath)
    return branchRead
  }
  const visited = new Set<string>()
  const signatures = await Promise.all(
    roots.configPaths.map((configPath) => readConfigPathSignatures(configPath, readBranch, visited))
  )
  // Includes are walked concurrently, so a shared include lands under whichever parent reaches it first.
  return [roots.envSignature, ...signatures.flat().sort()].join('\0')
}

async function readConfigPathSignatures(
  configPath: string,
  readBranch: () => Promise<string>,
  visited = new Set<string>()
): Promise<string[]> {
  const visitKey = normalizeConfigPathKey(configPath)
  if (visited.has(visitKey)) {
    return []
  }
  visited.add(visitKey)

  const {
    signature: ownSignature,
    stats,
    contentText
  } = await readConfigFileSignatureEntry(configPath)
  if (!stats) {
    cachedConfigIncludes.delete(visitKey)
    return [ownSignature]
  }

  const parsed = await readParsedConfigIncludes(configPath, visitKey, stats, contentText)
  if (!parsed) {
    return [ownSignature]
  }

  const includedSignatures = await Promise.all(
    parsed.paths.map((includedPath) => readConfigPathSignatures(includedPath, readBranch, visited))
  )
  // HEAD contents distinguish branch switches even on filesystems with coarse timestamps.
  const branchSignature = parsed.onBranch ? [await readBranch()] : []
  return [ownSignature, ...branchSignature, ...includedSignatures.flat()]
}

async function readParsedConfigIncludes(
  configPath: string,
  cacheKey: string,
  stats: ConfigFileStats,
  prefetchedText: string | undefined
): Promise<{ paths: readonly string[]; onBranch: boolean } | null> {
  const cached = cachedConfigIncludes.get(cacheKey)
  if (
    cached &&
    cached.mtimeMs === stats.mtimeMs &&
    cached.ctimeMs === stats.ctimeMs &&
    cached.size === stats.size &&
    cached.ino === stats.ino &&
    cached.contentHash === stats.contentHash
  ) {
    return cached
  }
  let configText: string
  if (prefetchedText !== undefined) {
    configText = prefetchedText
  } else {
    try {
      configText = await readFile(configPath, 'utf8')
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return null
      }
      throw error
    }
  }
  const parsed = parseIncludedConfigPaths(configText, dirname(configPath))
  cachedConfigIncludes.set(cacheKey, {
    ...stats,
    paths: parsed.paths,
    onBranch: parsed.onBranch
  })
  return parsed
}

async function readBranchSignature(headPath: string): Promise<string> {
  const head = await readFile(headPath, 'utf8')
  if (head.trim() === 'ref: refs/heads/.invalid') {
    throw new Error('Branch-dependent reftable config cannot be signed from loose HEAD')
  }
  // onbranch never matches detached HEAD, so commits there do not change effective config.
  return head.startsWith('ref:') ? head : 'detached'
}

function parseIncludedConfigPaths(
  configText: string,
  baseDir: string
): { paths: string[]; onBranch: boolean } {
  const includedPaths: string[] = []
  let inIncludeSection = false
  let onBranch = false
  let cursor = 0
  while (cursor <= configText.length) {
    const newlineIndex = configText.indexOf('\n', cursor)
    const end = newlineIndex === -1 ? configText.length : newlineIndex
    const lineEnd = end > cursor && configText.charCodeAt(end - 1) === 13 ? end - 1 : end
    let line = configText.slice(cursor, lineEnd).trim()
    if (line && !line.startsWith('#') && !line.startsWith(';')) {
      if (line.charCodeAt(0) === 91) {
        const section = parseConfigSection(line)
        if (section) {
          inIncludeSection = section.name === 'include' || /^includeif\s/.test(section.name)
          onBranch ||= /^includeif\s+"onbranch:/.test(section.name)
          line = section.rest
        }
      }
      if (inIncludeSection) {
        const includePath = parseIncludedConfigPath(line)
        if (includePath) {
          // Detach resolved path so cached entries never pin a multi-hundred-KB .git/config string.
          includedPaths.push(ownRetainedString(resolveGitHomeConfigPath(includePath, baseDir)))
        }
      }
    }
    if (newlineIndex === -1) {
      break
    }
    cursor = newlineIndex + 1
  }
  return { paths: includedPaths, onBranch }
}

function parseConfigSection(line: string): { name: string; rest: string } | null {
  if (!line.startsWith('[')) {
    return null
  }
  let quote: string | null = null
  for (let index = 1; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char !== ']') {
      continue
    }
    return {
      name: line.slice(1, index).replace(/\\(.)/g, '$1').trim().toLowerCase(),
      rest: line.slice(index + 1).trim()
    }
  }
  return null
}

function parseIncludedConfigPath(line: string): string | null {
  const match = line.match(/^path\s*=\s*(.+)$/i)
  if (!match) {
    return null
  }
  const rawValue = match[1].trim()
  if (!rawValue) {
    return null
  }
  const quotedValue = parseQuotedConfigValue(rawValue)
  if (quotedValue !== null) {
    return quotedValue
  }
  const value = stripInlineConfigComment(rawValue).trim()
  if (!value) {
    return null
  }
  return value
}

function parseQuotedConfigValue(rawValue: string): string | null {
  if (rawValue[0] !== '"') {
    return null
  }
  let out = ''
  for (let index = 1; index < rawValue.length; index += 1) {
    const char = rawValue[index]
    if (char === '\\' && index + 1 < rawValue.length) {
      index += 1
      const escaped = rawValue[index]
      if (escaped === 'n') {
        out += '\n'
      } else if (escaped === 't') {
        out += '\t'
      } else if (escaped === 'b') {
        out += '\b'
      } else {
        out += escaped
      }
      continue
    }
    if (char === '"') {
      const trailing = rawValue.slice(index + 1).trim()
      if (trailing && !trailing.startsWith('#') && !trailing.startsWith(';')) {
        return null
      }
      return out
    }
    out += char
  }
  return null
}

function stripInlineConfigComment(value: string): string {
  let out = ''
  let inQuotes = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '\\' && index + 1 < value.length) {
      index += 1
      out += value[index]
      continue
    }
    if (char === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && (char === '#' || char === ';')) {
      break
    }
    out += char
  }
  return out.trim()
}
