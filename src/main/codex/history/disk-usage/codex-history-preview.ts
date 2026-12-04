import { accessSync, constants, lstatSync, type BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  CODEX_HISTORY_NOTICE_BYTES,
  type CodexHistoryNoticeReading
} from '../../../../shared/diagnostics/perf-notice-signals'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { extractString } from '../../../../shared/text/trimmed-string'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import { resolveHostCodexManagedHomeVerdict } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import {
  foldName,
  goneFolderKey,
  goneFolderOf,
  isStillGone,
  listedLinksUnchanged,
  resolveListedFolders,
  resolveWorkspaceParents
} from '../../../workspaces/cleanup/chat-history/deleted-workspace-folders'
import { createCodexRolloutForkLinks } from '../cleanup/codex-rollout-fork-links'
import { codexRolloutThreadId, rolloutStem } from '../cleanup/codex-rollout-names'
import {
  isOutsideProtectedRoots,
  resolveProtectedRoots
} from '../cleanup/codex-rollout-protected-roots'
import { extractCodexLockIds } from '../cleanup/codex-rollout-writer-lock'
import { withWorkspaceFolderReadBudget } from '../../../workspaces/cleanup/chat-history/workspace-folder-read-budget'
import {
  CHANGED,
  STOP,
  createCodexHistoryPreviewReader,
  version
} from './codex-history-preview-reader'
import type { CodexHistoryPreviewRequest } from './codex-history-disk-usage-worker-protocol'

const MAX_CANDIDATES = 20_000

type Rollout = { path: string; stat: BigIntStats; stem: string | null }

function copyGroup(name: string): string {
  return foldName(name.replace(/\.zst$|\.orca-legacy-copy\.(?:\d+|probe)$/i, ''))
}

/** A single bounded read-only inventory. The existing sweep rechecks independently before unlink. */
export async function previewCodexHistory(
  request: CodexHistoryPreviewRequest,
  maxCandidates = MAX_CANDIDATES,
  minimumBytes = CODEX_HISTORY_NOTICE_BYTES
): Promise<CodexHistoryNoticeReading> {
  const now = Date.now()
  const reader = createCodexHistoryPreviewReader(request, now)
  const { checkpoint, probe, optional, directory, resolve, rememberDirectory, siblingNames } =
    reader
  let total = 0
  let freeableBytes = 0
  try {
    const discoveredHomes = [request.primaryHome, request.managedHome]
    const homes = new Set([...discoveredHomes, request.systemHome])
    for (const root of request.accountRoots) {
      const accounts = resolve(root)
      if (!accounts) {
        continue
      }
      rememberDirectory(accounts)
      for (const entry of directory(accounts)) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) {
          continue
        }
        const candidatePath = join(root, entry.name, 'home')
        const verdict = resolveHostCodexManagedHomeVerdict(
          {
            candidatePath,
            managedAccountsRoot: root,
            systemCodexHomePath: request.systemHome,
            expectedAccountId: entry.name
          },
          {
            checkpoint,
            readMarker: reader.readMarker
          }
        )
        if (verdict.kind === 'indeterminate') {
          throw verdict.error
        }
        if (verdict.kind === 'owned') {
          homes.add(candidatePath)
        }
      }
    }
    const discovered = new Set(discoveredHomes)
    const roots = new Map<string, { sessions: boolean; owned: boolean; home: string }>()
    for (const home of [...homes, ...(request.importHome ? [request.importHome] : [])]) {
      for (const subdir of ['sessions', 'archived_sessions', '.orca-set-aside-rollouts']) {
        const root = resolve(join(home, subdir))
        if (root && (!roots.has(root) || (subdir === 'sessions' && discovered.has(home)))) {
          roots.set(root, {
            sessions: subdir === 'sessions' && discovered.has(home),
            owned: homes.has(home) && subdir !== '.orca-set-aside-rollouts',
            home: dirname(root)
          })
        }
      }
    }

    const inodes = new Set<string>()
    const names = new Map<string, number>()
    const walked = new Set<string>()
    const rollouts: Rollout[] = []
    let referenceInventoryComplete = true
    for (const [root, source] of roots) {
      for (const pending = [root]; pending.length > 0;) {
        const folder = pending.pop()!
        if (walked.has(folder)) {
          referenceInventoryComplete = false
          continue
        }
        walked.add(folder)
        rememberDirectory(folder)
        for (const entry of directory(folder)) {
          const path = join(folder, entry.name)
          const id = codexPhysicalRolloutId(entry.name)
          if (entry.isDirectory()) {
            pending.push(path)
            if (!id) {
              continue
            }
          }
          if (entry.isSymbolicLink() && source.owned && !id) {
            // A junction under an owned history directory can conceal extra names for a stem.
            referenceInventoryComplete = false
          }
          if (!id && !entry.name.includes('.orca-legacy-copy.')) {
            continue
          }
          const key = copyGroup(entry.name)
          names.set(key, (names.get(key) ?? 0) + 1)
          if (!entry.isFile()) {
            continue
          }
          const stat = optional(() => lstatSync(path, { bigint: true }))
          if (!stat?.isFile()) {
            referenceInventoryComplete = false
            continue
          }
          const inode = stat.ino === 0n ? path : `${stat.dev}:${stat.ino}`
          if (!inodes.has(inode)) {
            inodes.add(inode)
            total += Number(stat.blocks * 512n)
          }
          if (source.owned && id) {
            rollouts.push({
              path,
              stat,
              stem: source.sessions ? rolloutStem([source.home], path) : null
            })
          }
        }
      }
    }
    if (total < minimumBytes) {
      return { status: 'small' }
    }
    if (!referenceInventoryComplete) {
      throw CHANGED
    }

    const locks = reader.readWriterLocks(homes)
    const forkLinks = createCodexRolloutForkLinks()
    const candidates: { file: Rollout; cwd: string }[] = []
    for (const file of rollouts) {
      const { compressed, payload, links } = await reader.readHeader(file.path, file.stat)
      const id = codexPhysicalRolloutId(file.path)!
      const thread = codexRolloutThreadId(file.path)!
      forkLinks.link(id, links.base, links.attachedTo, thread)
      const cwd = extractString(payload.cwd)
      if (
        file.stem &&
        cwd &&
        isAbsolute(cwd) &&
        !readCodexNonUserOrigin(payload) &&
        now - Number(file.stat.mtimeMs) >= WORKSPACE_CLEANUP_RULE_GRACE_MS &&
        file.stat.nlink === 1n &&
        file.stat.ino !== 0n &&
        extractCodexLockIds(file.stem).every((lock) => !locks.has(`${lock}.lock`)) &&
        !compressed &&
        names.get(foldName(basename(file.stem))) === 1
      ) {
        candidates.push({ file, cwd })
      }
    }

    const listed = await withWorkspaceFolderReadBudget(checkpoint, () =>
      resolveListedFolders(request.listed)
    )
    if (!listed.complete) {
      throw CHANGED
    }
    for (const parent of request.parents) {
      resolve(parent)
    }
    const parents = await withWorkspaceFolderReadBudget(checkpoint, () =>
      resolveWorkspaceParents(request.parents, listed)
    )
    const inScope = createAiVaultScopeCwdMatcher(parents.scopePaths)
    const gone = new Map<string, string | null>()
    const protectedFolders = new Map<string, boolean>()
    const homesToSweep = {
      homes: [...homes],
      protectedRoots: request.importHome ? [request.importHome] : []
    }
    const group = (cwd: string): Promise<string | null> =>
      withWorkspaceFolderReadBudget(checkpoint, async () => {
        if (!gone.has(cwd)) {
          const folder = await goneFolderOf(cwd)
          const key = folder && goneFolderKey(folder)
          gone.set(
            cwd,
            folder &&
              key &&
              inScope(cwd) &&
              parents.ids.has(folder.ancestorId) &&
              !listed.claims.has(key) &&
              (await isStillGone(folder, siblingNames))
              ? key
              : null
          )
        }
        return gone.get(cwd) ?? null
      })

    reader.beginCandidateChecks()
    let checked = 0
    for (const { file, cwd } of candidates) {
      try {
        checkpoint()
        if (
          forkLinks.isReferenced(codexPhysicalRolloutId(file.path)!) ||
          forkLinks.hasAttachedChild(codexRolloutThreadId(file.path)!)
        ) {
          continue
        }
        if (++checked > maxCandidates) {
          throw STOP
        }
        const origin = await group(cwd)
        if (!origin) {
          continue
        }
        const lastCwd = reader.readLastCwd(file.path, file.stat)
        if (!lastCwd || (await group(lastCwd)) !== origin) {
          continue
        }
        const folder = dirname(file.path)
        if (!protectedFolders.has(folder)) {
          const roots = await resolveProtectedRoots(homesToSweep, file.stem!, checkpoint)
          const outside = await isOutsideProtectedRoots(file.path, roots, checkpoint)
          const removable = outside && !(probe(() => lstatSync(folder)).mode & 0o1000)
          if (removable) {
            probe(() => accessSync(folder, constants.W_OK | constants.X_OK))
          }
          protectedFolders.set(folder, !removable)
        }
        const latest = optional(() => lstatSync(file.path, { bigint: true }))
        if (!protectedFolders.get(folder) && latest && version(latest) === version(file.stat)) {
          freeableBytes += Number(latest.blocks * 512n)
        }
      } catch (error) {
        if (error === STOP) {
          break
        }
      }
    }
    reader.beginVerification()
    if (!(await withWorkspaceFolderReadBudget(checkpoint, () => listedLinksUnchanged(listed)))) {
      throw CHANGED
    }
    reader.verify()
    return { status: 'large', freeableBytes }
  } catch {
    return total >= minimumBytes ? { status: 'large', freeableBytes: 0 } : { status: 'unknown' }
  }
}
