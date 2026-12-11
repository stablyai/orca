import { delimiter } from 'node:path'
import type {
  AiVaultAgent,
  AiVaultScanIssue
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { discoverFiles } from './session-scanner-discovery'
import type { SessionRootChildLinks } from './session-root-child-links'
import { opencodeDiscoveries } from '../scanners/opencode/session-scanner-opencode-sources'
import { zcodeDiscoveries } from '../scanners/zcode/session-scanner-zcode-sources'
import { devinDatabaseDiscoveries } from '../scanners/devin/session-scanner-devin-sources'
import { hermesDiscoveries } from '../scanners/hermes/session-scanner-hermes-sources'
import { antigravityDiscoveries } from '../scanners/antigravity/session-scanner-antigravity-sources'
import { cursorAcpDiscoveries } from '../scanners/cursor/session-scanner-cursor-acp-sessions'
import { orcaJournalDiscoveries } from '../scanners/orca-journal/session-scanner-orca-journal-sources'
import { AI_VAULT_AGENT_SOURCES, type AiVaultAgentSource } from './session-scanner-agent-sources'
import { normalizedWslHomeDirs, realDirAliases } from './session-scanner-roots'
import { configureOpenCodeWslReaders } from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { scopeOnlyScan, scopeWalksAgentFiles } from '../scope/session-scope-cwd'
import type { AiVaultScanOptions, SessionFileDiscovery } from '../session-scanner-types'

export async function discoverAiVaultSessionSources(args: {
  options: AiVaultScanOptions
  limitPerAgent: number
  issues: AiVaultScanIssue[]
}): Promise<SessionFileDiscovery[]> {
  const { options, limitPerAgent, issues } = args
  if (options.wslOpenCodeReaders) {
    configureOpenCodeWslReaders(options.wslOpenCodeReaders)
  }
  const wslHomeDirs = normalizedWslHomeDirs(options.wslHomeDirs)

  const [custom, agents] = await Promise.all([
    Promise.all([
      ...opencodeDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...zcodeDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...hermesDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...devinDatabaseDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
      ...antigravityDiscoveries(options, wslHomeDirs, limitPerAgent, issues),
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
                issues
              )
            ]
          : []
      )
    )
  ])
  const native = [...custom, ...agents.flat()]
  const journal = await orcaJournalDiscoveries(options, limitPerAgent, issues, native)
  return [...native, ...journal]
}

async function agentDiscoveries(
  agent: AiVaultAgent,
  source: AiVaultAgentSource,
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery[]> {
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
  let rootChildLinks: SessionRootChildLinks | undefined
  if (source.followRootChildLinks) {
    // Loaded on use so workers that share the scanner's startup chunk stay within their size budgets.
    const { SessionRootChildLinks } = await import('./session-root-child-links')
    rootChildLinks = new SessionRootChildLinks(rootDirs, options.signal)
  }
  const discover = async (rootDir: string): Promise<SessionFileDiscovery> => {
    const discovery = await discoverFiles({
      rootDir,
      limit,
      agent,
      issues,
      extensions: [...source.extensions],
      filePredicate: source.filePredicate,
      selectFiles: source.selectFiles,
      contentDependencyPath: source.contentDependencyPath,
      directoryPredicate: source.directoryPredicate,
      keepScopeFiles: scopeWalksAgentFiles(agent, options.scopePaths),
      statCache: options.statCache,
      rootChildLinks,
      signal: options.signal
    })
    const aliasRootDirs = aliases?.get(rootDir)
    return aliasRootDirs?.length ? { ...discovery, aliasRootDirs } : discovery
  }
  return source.mergeRootDiscoveries
    ? [await mergedDiscovery(agent, rootDirs, limit, discover)]
    : Promise.all(rootDirs.map(discover))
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
