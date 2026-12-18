import { basename, extname, join } from 'node:path'
import { ClaudeProjectSamples } from './session-scanner-claude-project-cache'
import { claudeProjectBuckets } from '../scanners/claude/claude-project-dir-encoding'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import type { AiVaultScanIssue } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { wslGatedReaddir } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { openAiVaultScanSource } from '../scan-lifecycle/ai-vault-scan-progress'
import { SCAN_ISSUE_LIMIT, recordSessionScanIssue } from '../parsing/session-scan-issues'
import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type { CwdBucketLayout } from './session-cwd-bucket-layouts'
import type { FileWithMtime } from '../session-scanner-types'
import {
  addBoundedFile,
  cachedProjectDirCwd,
  hasMixedProjectCwds,
  cwdBucketScopePrefixes,
  listProjectDirs,
  collectBucketFiles,
  recordRefusal,
  type IssueSink
} from './session-scanner-scope-discovery'

const TRANSCRIPT_EXTENSIONS = new Set(['.jsonl'])
type BucketMatch = 'confirmed' | 'moved' | 'shared' | 'unknown'
export type CwdBucketInventory = {
  layout: CwdBucketLayout
  // With no recency pass behind it, files a cwd probe can't place are kept for the parse to decide.
  scopeOnly: boolean
  directories: { directory: string; paths: string[]; match: BucketMatch }[]
  issues: { before: number; issue: AiVaultScanIssue }[]
}

export async function yieldScanInventory(index: number, signal?: AbortSignal): Promise<void> {
  if (index % 256 === 0) {
    await yieldToEventLoop()
  }
  throwIfAiVaultScanCancelled(signal)
}

type InScopeDiscoveryArgs = {
  rootDirs: readonly string[]
  scopePaths: readonly string[]
  limit: number
  excludedFilePaths: ReadonlySet<string>
  issues: AiVaultScanIssue[]
  scopeOnly?: boolean
  signal?: AbortSignal
}

export async function discoverInScopeCwdBucketFiles(
  layout: CwdBucketLayout,
  args: InScopeDiscoveryArgs
): Promise<FileWithMtime[]> {
  const inventory = await inventoryCwdBucketFiles(layout, args)
  return selectCwdBucketFiles(inventory, args)
}

/** Freeze names only; winner-dependent header/stat decisions remain in selection. */
export async function inventoryCwdBucketFiles(
  layout: CwdBucketLayout,
  args: Omit<InScopeDiscoveryArgs, 'excludedFilePaths' | 'issues'>,
  issueLimit = SCAN_ISSUE_LIMIT
): Promise<CwdBucketInventory> {
  const inventory: CwdBucketInventory = {
    layout,
    scopeOnly: args.scopeOnly === true,
    directories: [],
    issues: []
  }
  if (args.scopePaths.length === 0 || args.limit <= 0) {
    return inventory
  }
  const record: IssueSink = (issue) => {
    if (inventory.issues.length < issueLimit) {
      inventory.issues.push({ before: inventory.directories.length, issue })
    }
  }
  const prefixes = cwdBucketScopePrefixes(layout, args.scopePaths)
  const inScope = createAiVaultScopeCwdMatcher(args.scopePaths)
  let index = 0
  for (const rootDir of args.rootDirs.flatMap(layout.bucketDirs ?? ((dir) => [dir]))) {
    throwIfAiVaultScanCancelled(args.signal)
    let close: () => void = () => undefined
    try {
      const directories = await listProjectDirs(
        layout,
        rootDir,
        prefixes,
        record,
        args.signal,
        () => {
          close = openAiVaultScanSource(args.signal, layout.agent)
        }
      )
      for (const directory of directories) {
        await yieldScanInventory(index++, args.signal)
        let match: BucketMatch = 'confirmed'
        if (layout.agent === 'claude') {
          const cwd = await cachedProjectDirCwd(directory, record, layout.agent, args.signal)
          if (!inScope(cwd, directory)) {
            const bucket = basename(directory)
            if (cwd && !claudeProjectBuckets(cwd).has(bucket)) {
              // A moved transcript can start at its old cwd.
              match = 'moved'
            } else if (
              prefixes.has(bucket.toLowerCase()) ||
              (!args.scopeOnly &&
                (await hasMixedProjectCwds(directory, record, layout.agent, args.signal)))
            ) {
              match = 'shared'
            } else if (args.scopeOnly) {
              match = 'unknown'
            } else {
              continue
            }
          }
        }
        const paths: string[] = []
        try {
          const entries = await wslGatedReaddir(directory, 'scan', args.signal)
          for (const entry of entries) {
            await yieldScanInventory(index++, args.signal)
            if (entry.isFile() && TRANSCRIPT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
              paths.push(join(directory, entry.name))
            }
          }
        } catch (err) {
          throwIfAiVaultScanCancelled(args.signal)
          recordRefusal(record, directory, err, layout.agent)
        }
        inventory.directories.push({ directory, paths, match })
      }
    } finally {
      close()
    }
  }
  return inventory
}

/** Replay selection with diagnostics in discovery order. */
export async function selectCwdBucketFiles(
  inventory: CwdBucketInventory,
  args: Pick<
    InScopeDiscoveryArgs,
    'scopePaths' | 'limit' | 'excludedFilePaths' | 'issues' | 'signal'
  >
): Promise<FileWithMtime[]> {
  const { layout } = inventory
  const collected = new Map<string, FileWithMtime>()
  const unverified = new Map<string, FileWithMtime>()
  const supplemental = new Map<string, FileWithMtime>()
  const targets = {
    confirmed: collected,
    moved: unverified,
    shared: inventory.scopeOnly ? unverified : supplemental,
    unknown: unverified
  }
  const record: IssueSink = (issue) => recordSessionScanIssue(args.issues, issue)
  const inScope = createAiVaultScopeCwdMatcher(args.scopePaths)
  // A dedicated workspace scan already admits every unknown file until the budget fills.
  const crowded =
    inventory.scopeOnly &&
    inventory.directories.reduce(
      (total, dir) => total + (dir.match === 'confirmed' ? 0 : dir.paths.length),
      0
    ) > args.limit
  let issueIndex = 0
  for (let index = 0; index <= inventory.directories.length; index++) {
    await yieldScanInventory(index, args.signal)
    while (inventory.issues[issueIndex]?.before === index) {
      record(inventory.issues[issueIndex++].issue)
    }
    const bucket = inventory.directories[index]
    if (!bucket) {
      break
    }
    const { match } = bucket
    const uncertain =
      crowded && match === 'unknown'
        ? { samples: new ClaudeProjectSamples(), files: new Map<string, FileWithMtime>() }
        : undefined
    const reserve = crowded && match !== 'confirmed'
    await collectBucketFiles({
      paths: bucket.paths,
      agent: layout.agent,
      inScope: layout.agent !== 'claude' ? inScope : undefined,
      issues: record,
      collected: targets[match],
      onFileObserved: reserve
        ? (file) => {
            uncertain?.samples.observe(file)
            addBoundedFile(uncertain?.files ?? supplemental, args.limit, file)
          }
        : undefined,
      ...(inventory.scopeOnly ? { unknown: unverified } : {}),
      limit: args.limit,
      excludedFilePaths: args.excludedFilePaths,
      signal: args.signal
    })
    if (uncertain) {
      uncertain.samples.commit()
      if (await hasMixedProjectCwds(bucket.directory, record, layout.agent, args.signal)) {
        for (const file of uncertain.files.values()) {
          addBoundedFile(supplemental, args.limit, file)
        }
      }
    }
  }
  inventory.directories.length = 0
  inventory.issues.length = 0
  const newestFirst = (left: FileWithMtime, right: FileWithMtime): number =>
    right.mtimeMs - left.mtimeMs
  // Only use spare parse slots so a shared bucket can never displace a previous result.
  const selected = [...collected.values(), ...unverified.values()]
  for (const file of [...supplemental.values()].sort(newestFirst)) {
    if (selected.length >= 2 * args.limit) {
      break
    }
    if (!unverified.has(file.path)) {
      selected.push(file)
    }
  }
  return selected.sort(newestFirst)
}
