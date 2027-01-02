import { delimiter, win32 } from 'node:path'
import type { AiVaultAgent, AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { parseCodexRolloutThreadId } from '../../codex/history/rollouts/codex-rollout-thread-id'
import { discoverFiles } from './session-scanner-discovery'
import type { SessionDiscoveryStatCache } from './session-discovery-stat-cache'
import { opencodeDiscoveries } from '../scanners/opencode/session-scanner-opencode-sources'
import { zcodeDiscoveries } from '../scanners/zcode/session-scanner-zcode-sources'
import { devinDatabaseDiscoveries } from '../scanners/devin/session-scanner-devin-sources'
import { hermesDiscoveries } from '../scanners/hermes/session-scanner-hermes-sources'
import { antigravityDiscoveries } from '../scanners/antigravity/session-scanner-antigravity-sources'
import { cursorAcpDiscoveries } from '../scanners/cursor/session-scanner-cursor-acp-sessions'
import {
  orcaJournalDiscoveries,
  prepareOrcaJournalDiscovery,
  type PreparedOrcaJournalDiscovery
} from '../scanners/orca-journal/session-scanner-orca-journal-sources'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'
import type { AiVaultAgentSource } from './ai-vault-agent-source'
import { normalizedWslHomeDirs, realDirAliases } from './session-scanner-roots'
import { configureOpenCodeWslReaders } from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { scopeOnlyScan, scopeWalksAgentFiles } from '../scope/session-scope-cwd'
import type { AiVaultScanOptions, SessionFileDiscovery } from '../session-scanner-types'
import type { UnlimitedSessionIndex } from '../scan-paging/unlimited-session-index'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { claudeArchiveFilter } from '../scanners/claude/session-scanner-claude-archive'

export async function discoverAiVaultSessionSources(args: {
  options: AiVaultScanOptions
  limitPerAgent: number
  issues: AiVaultScanIssue[]
  unlimitedIndex?: UnlimitedSessionIndex
  excludeArchivedClaude?: boolean
}): Promise<SessionFileDiscovery[]> {
  const { options, limitPerAgent, issues, unlimitedIndex } = args
  if (options.wslOpenCodeReaders) {
    configureOpenCodeWslReaders(options.wslOpenCodeReaders)
  }
  const wslHomeDirs = normalizedWslHomeDirs(options.wslHomeDirs)

  const preparedJournalPromise = prepareOrcaJournalDiscovery(options)
  const activeJournalIdsPromise = options.statCache?.isReusing
    ? preparedJournalPromise
        .then((prepared) => buildActiveJournalNativeIdsByAgent(prepared, options.statCache!))
        .catch(() => null)
    : undefined

  const [custom, agents, preparedJournal] = await Promise.all([
    Promise.all([
      ...opencodeDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...zcodeDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...hermesDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...devinDatabaseDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...antigravityDiscoveries(
        options,
        wslHomeDirs,
        limitPerAgent,
        issues,
        preparedJournalPromise
      ),
      ...cursorAcpDiscoveries(options, wslHomeDirs, limitPerAgent, issues)
    ]),
    Promise.all(
      Object.entries(AI_VAULT_AGENT_SOURCES).flatMap(([agent, source]) =>
        source
          ? [
              agentDiscoveries(
                agent as AiVaultAgent,
                source,
                options,
                wslHomeDirs,
                limitPerAgent,
                issues,
                {
                  excludeArchivedClaude: args.excludeArchivedClaude === true,
                  unlimitedIndex,
                  activeJournalIdsPromise
                }
              )
            ]
          : []
      )
    ),
    preparedJournalPromise
  ])
  const native = [...custom, ...agents.flat()]
  const streamedPaths = await unlimitedIndex?.finishDiscovery()
  const journal = await orcaJournalDiscoveries(
    options,
    limitPerAgent,
    issues,
    native,
    streamedPaths,
    preparedJournal,
    args.excludeArchivedClaude
  )
  return [...native, ...journal]
}

function buildActiveJournalNativeIdsByAgent(
  prepared: PreparedOrcaJournalDiscovery | null,
  statCache: SessionDiscoveryStatCache
): Map<AiVaultAgent, Set<string>> | null {
  if (!prepared || prepared.status !== 'ready' || prepared.rows.length === 0) {
    return null
  }
  const byAgent = new Map<AiVaultAgent, Set<string>>()
  for (const row of prepared.rows) {
    if (!row.nativeId || statCache.isQuietTimestamp(row.mtimeMs)) {
      continue
    }
    const targets: readonly AiVaultAgent[] = row.agent === 'omp' ? ['omp', 'pi'] : [row.agent]
    for (const target of targets) {
      const source = AI_VAULT_AGENT_SOURCES[target]
      if (!source || source.contentDependencyPath || source.contentRevision) {
        continue
      }
      const ids = byAgent.get(target) ?? new Set<string>()
      ids.add(row.nativeId)
      byAgent.set(target, ids)
    }
  }
  return byAgent.size > 0 ? byAgent : null
}

function lowerFileStem(filePath: string): string {
  const name = win32.basename(filePath)
  const ext = win32.extname(name)
  return (ext ? name.slice(0, -ext.length) : name).toLowerCase()
}

function matchesUnderscoreStem(stem: string, lowerIds: ReadonlySet<string>): boolean {
  if (lowerIds.has(stem)) {
    return true
  }
  const first = stem.indexOf('_')
  if (first !== -1 && lowerIds.has(stem.slice(first + 1))) {
    return true
  }
  const last = stem.lastIndexOf('_')
  return last > first && lowerIds.has(stem.slice(last + 1))
}

function createActiveNativeIdMatcher(
  agent: AiVaultAgent,
  ids: ReadonlySet<string> | undefined
): ((path: string) => boolean) | null {
  if (!ids || ids.size === 0) {
    return null
  }
  const lowerIds = new Set<string>()
  const normalizedPaths = agent === 'pi' ? new Set<string>() : null
  for (const id of ids) {
    lowerIds.add(id.toLowerCase())
    if (normalizedPaths && (id.includes('/') || id.includes('\\'))) {
      normalizedPaths.add(normalizeRuntimePathForComparison(id))
    }
  }
  if (agent === 'codex') {
    return (path) => {
      const parsed = parseCodexRolloutThreadId(path)
      return (parsed !== null && lowerIds.has(parsed.threadId)) || lowerIds.has(lowerFileStem(path))
    }
  }
  if (agent === 'pi' || agent === 'omp') {
    return (path) =>
      (normalizedPaths !== null &&
        normalizedPaths.size > 0 &&
        normalizedPaths.has(normalizeRuntimePathForComparison(path))) ||
      matchesUnderscoreStem(lowerFileStem(path), lowerIds)
  }
  return (path) =>
    lowerIds.has(lowerFileStem(path)) ||
    lowerIds.has(win32.basename(win32.dirname(path)).toLowerCase())
}

async function agentDiscoveries(
  agent: AiVaultAgent,
  source: AiVaultAgentSource,
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[],
  scan: {
    excludeArchivedClaude: boolean
    unlimitedIndex?: UnlimitedSessionIndex
    activeJournalIdsPromise?: Promise<Map<AiVaultAgent, Set<string>> | null>
  }
): Promise<SessionFileDiscovery[]> {
  const { excludeArchivedClaude, unlimitedIndex, activeJournalIdsPromise } = scan
  const declaredRootDirs = source.rootDirs(options, wslHomeDirs)
  const aliases = source.dedupeRealRootDirs ? await realDirAliases(declaredRootDirs) : null
  const rootDirs = aliases ? [...aliases.keys()] : declaredRootDirs
  // Scope-only reads cwd buckets through the scope pass; Pi stays listed because OMP's dedupe needs its listing.
  if (
    scopeOnlyScan(options) &&
    !scopeWalksAgentFiles(agent, options.scopePaths) &&
    agent !== 'pi'
  ) {
    return rootDirs.map((rootDir) => ({ agent, rootDir, files: [] }))
  }
  const { filePredicate, directoryPredicate } = source
  const scanAdmits = source.scanFilePredicate?.(options)
  // Shared by every root, so a live copy in one outweighs an archived copy in another.
  const archives = agent === 'claude' && excludeArchivedClaude ? claudeArchiveFilter() : undefined
  const bypassStatReuse =
    activeJournalIdsPromise && !source.contentDependencyPath && !source.contentRevision
      ? activeJournalIdsPromise.then((byAgent) =>
          createActiveNativeIdMatcher(agent, byAgent?.get(agent))
        )
      : undefined
  const discover = async (rootDir: string): Promise<SessionFileDiscovery> => {
    // WSL roots keep the whole listing (a refused distro drops every file it gave), as do Pi and OMP,
    // whose shared roots are deduplicated across both listings. Codex with several homes keeps a
    // compact listing so copies of one rollout are chosen as one candidate.
    const overflow =
      isWslUncPath(rootDir) || agent === 'pi' || agent === 'omp'
        ? undefined
        : agent === 'codex' && rootDirs.length > 1
          ? unlimitedIndex?.codexSink(rootDir)
          : unlimitedIndex?.sink(agent, rootDir)
    const discovery = await discoverFiles({
      rootDir,
      limit: overflow ? 0 : limit,
      agent,
      issues,
      extensions: [...source.extensions],
      filePredicate:
        filePredicate || scanAdmits
          ? (path, root) =>
              (filePredicate?.(path, root, options) ?? true) && (scanAdmits?.(path, root) ?? true)
          : undefined,
      selectFiles: source.selectFiles,
      contentDependencyPath: source.contentDependencyPath,
      contentRevision: source.contentRevision,
      directoryPredicate:
        directoryPredicate &&
        ((name, depth, parent) => directoryPredicate(name, depth, parent, options)),
      excludeFile: archives?.excludeFile,
      onDirectoryEntries: archives?.onDirectoryEntries,
      keepScopeFiles: scopeWalksAgentFiles(agent, options.scopePaths),
      overflow,
      statCache: options.statCache,
      bypassStatReuse,
      signal: options.signal
    })
    const aliasRootDirs = aliases?.get(rootDir)
    return aliasRootDirs?.length ? { ...discovery, aliasRootDirs } : discovery
  }
  if (source.mergeRootDiscoveries) {
    return [await mergedDiscovery(agent, rootDirs, limit, discover)]
  }
  const discoveries = await Promise.all(rootDirs.map(discover))
  const archivedSessionIds = archives?.archivedSessionIds()
  return archivedSessionIds
    ? discoveries.map((discovery) => ({ ...discovery, archivedSessionIds }))
    : discoveries
}

// Alternate roots share one recency limit per install.
async function mergedDiscovery(
  agent: AiVaultAgent,
  rootDirs: readonly string[],
  limit: number,
  discover: (rootDir: string) => Promise<SessionFileDiscovery>
): Promise<SessionFileDiscovery> {
  const discoveries = await Promise.all(rootDirs.map(discover))
  const files = discoveries
    .flatMap((discovery) => discovery.files)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
  const scopeFiles = discoveries.some((discovery) => discovery.scopeFiles)
    ? [...files.slice(limit), ...discoveries.flatMap((discovery) => discovery.scopeFiles ?? [])]
    : undefined
  const aliasRootDirs = discoveries.flatMap((discovery) => discovery.aliasRootDirs ?? [])
  return {
    agent,
    rootDir: rootDirs.join(delimiter),
    files: files.slice(0, limit),
    ...(scopeFiles ? { scopeFiles } : {}),
    ...(aliasRootDirs.length ? { aliasRootDirs } : {})
  }
}
