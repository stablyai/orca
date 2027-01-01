import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import {
  WORKTREE_CREATE_PREPARATION_DIRECTORY,
  createWorktreePreparationLockReason
} from '#shared/worktree/creation/create-preparation'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { bumpPreparationWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import {
  readSharedSparseCheckoutConfig,
  resolveGitCommonDir
} from '../sparse-checkout/worktree-sparse-state'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import {
  isCowHelperSupportedPlatform,
  probeCowSupport,
  resolveWorktreeCowHelperPath
} from './worktree-cow-clone-helper'
import { isFullCheckoutFingerprint } from './worktree-cow-config-fingerprint'
import {
  beginCowTemplateBuild,
  cowTemplateKey,
  cowTemplatePathKey,
  cowTemplates,
  discardCowTemplateEntry,
  endCowTemplateBuild,
  evictOverflowCowTemplates,
  isCowTemplateMarkedIneligible,
  readCowTemplateMachineIdentity,
  readEffectiveCheckoutConfigFingerprint,
  scheduleCowTemplateIdleEviction,
  type CowTemplateEntry
} from './worktree-cow-template-registry'
import { addLockedWorktreePreparation } from './worktree-preparation-add'
import { verifyWorktreePreparationLockAtPath } from './worktree-preparation-lock'
import { WorktreePreparationOperation } from './worktree-preparation-operation'

export {
  _resetCowTemplatesForTests,
  discardCowTemplatesForRepo,
  getReadyCowTemplate,
  hasPendingCowTemplateWork,
  retryPendingCowTemplateDiscards
} from './worktree-cow-template-registry'
export { trySeedWorktreeFromReadyCowTemplate } from './worktree-cow-template-seed'

// Clean template checkouts disable untracked cache and fsmonitor so cloned indexes never carry UNTR/FSMN.
const TEMPLATE_CLEAN_INDEX_GIT_ARGS = [
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.fsmonitor=false'
] as const

/** True when CoW worktree seeding is possible on this host, filesystem, and repo configuration. */
async function isCowWorktreeEligible(
  repoPath: string,
  workspaceRoot: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  if (!isCowHelperSupportedPlatform() || process.env.GIT_INDEX_FILE) {
    return false
  }
  if (isCowTemplateMarkedIneligible(cowTemplateKey(repoPath, workspaceRoot))) {
    return false
  }
  if (
    wslDistroForCommand(repoPath, options.wslDistro) ||
    wslDistroForCommand(workspaceRoot, options.wslDistro)
  ) {
    return false
  }
  if ((await resolveWorktreeCowHelperPath()) === null) {
    return false
  }
  // A sparse sibling can enable worktreeConfig without making new worktrees sparse.
  const [cowKind, config] = await Promise.all([
    probeCowSupport(workspaceRoot, workspaceRoot),
    readSharedSparseCheckoutConfig(repoPath, options)
  ])
  return cowKind !== null && config?.sparseCheckout === false
}

/** Ensure a clean, locked CoW template exists for (repoPath, workspaceRoot) at `baseRef`. */
export function ensureCowTemplateForRepo(
  repoPath: string,
  workspaceRoot: string,
  baseRef: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  const key = cowTemplateKey(repoPath, workspaceRoot)
  if (isCowTemplateMarkedIneligible(key)) {
    return Promise.resolve(false)
  }
  const existing = cowTemplates.get(key)
  if (existing && !existing.retired) {
    return existing.ready
  }

  const templateId = `${process.pid}-${randomUUID()}`
  const preparationRoot = join(workspaceRoot, WORKTREE_CREATE_PREPARATION_DIRECTORY)
  const templatePath = join(preparationRoot, templateId)

  const entry: CowTemplateEntry = {
    key,
    repoPath,
    repoPathKey: cowTemplatePathKey(repoPath),
    workspaceRoot,
    templatePath,
    gitDir: '',
    commonDir: '',
    configFingerprint: null,
    lockPath: '',
    lockReason: '',
    headOid: '',
    hashLen: 20,
    activeCloners: 0,
    retired: false,
    idleTimer: null,
    idleResolvers: [],
    ready: Promise.resolve(false),
    discardPromise: null,
    discardAttempts: 0
  }

  const buildOptions: GitWorktreeExecOptions = {
    ...options,
    signal: undefined,
    admissionTier: options.admissionTier ?? 'background'
  }

  beginCowTemplateBuild()
  entry.ready = (async (): Promise<boolean> => {
    try {
      await mkdir(preparationRoot, { recursive: true })
      if (!(await isCowWorktreeEligible(repoPath, workspaceRoot, buildOptions))) {
        return false
      }
      const [machineIdentity, oidResult] = await Promise.all([
        readCowTemplateMachineIdentity(),
        gitExecFileAsync(
          ['rev-parse', '--verify', `${baseRef}^{commit}`],
          gitExecOptions(repoPath, buildOptions)
        )
      ])
      const lockReason = createWorktreePreparationLockReason(templateId, machineIdentity)
      entry.lockReason = lockReason
      const headOid = oidResult.stdout.trim()
      if (headOid.length !== 40 && headOid.length !== 64) {
        return false
      }

      const operation = new WorktreePreparationOperation(buildOptions)
      try {
        await operation.withMaintenancePaused(() =>
          runWithGitReadCacheInvalidation(async () => {
            const workers = await checkoutWorkersGitArgs(repoPath, buildOptions)
            const lockPath = await addLockedWorktreePreparation(
              repoPath,
              templatePath,
              headOid,
              lockReason,
              { ...buildOptions, timeout: resolveWorktreeAddTimeoutMs() },
              operation
            )
            entry.lockPath = lockPath
            entry.gitDir = dirname(lockPath)
            entry.commonDir = await resolveGitCommonDir(entry.gitDir)
            entry.configFingerprint = await readEffectiveCheckoutConfigFingerprint(
              repoPath,
              entry.commonDir,
              entry.gitDir,
              buildOptions
            )
            if (entry.configFingerprint === null) {
              throw new Error('Could not fingerprint effective Git checkout configuration')
            }
            // Seeding requires the destination to match this same full-checkout fingerprint.
            if (!isFullCheckoutFingerprint(entry.configFingerprint)) {
              throw new Error('Cannot seed a full checkout from a sparse template')
            }
            // Match `git worktree add`, which always invokes `reset --hard --no-recurse-submodules`.
            await gitExecFileAsync(
              [
                ...TEMPLATE_CLEAN_INDEX_GIT_ARGS,
                ...workers,
                'reset',
                '--hard',
                '--no-recurse-submodules',
                headOid
              ],
              {
                ...gitExecOptions(templatePath, buildOptions),
                admissionClass: 'checkout',
                timeout: resolveWorktreeAddTimeoutMs()
              }
            )
            await verifyWorktreePreparationLockAtPath(lockPath, lockReason)
          })
        )
        operation.complete()
      } catch (error) {
        await operation.discard().catch(() => {})
        entry.lockPath = ''
        throw error
      } finally {
        bumpPreparationWorktreeScanGeneration(repoPath)
      }

      if (entry.retired) {
        void discardCowTemplateEntry(entry)
        return false
      }
      entry.headOid = headOid
      entry.hashLen = headOid.length === 64 ? 32 : 20
      scheduleCowTemplateIdleEviction(entry)
      return true
    } catch {
      if (entry.lockPath) {
        void discardCowTemplateEntry(entry)
      }
      return false
    } finally {
      endCowTemplateBuild()
      // Never leave an unready entry pinned in the map after eligibility failure or abort.
      if (!entry.headOid && cowTemplates.get(key) === entry) {
        cowTemplates.delete(key)
      }
    }
  })()

  cowTemplates.set(key, entry)
  evictOverflowCowTemplates(key)
  return entry.ready
}

/**
 * Start background template warm-up when no ready template exists yet.
 * Returns a non-rejecting readiness promise while building, or undefined when already ready/unsupported.
 */
export function warmCowTemplateInBackground(
  repoPath: string,
  workspaceRoot: string,
  baseRef: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> | undefined {
  if (
    !isCowHelperSupportedPlatform() ||
    process.env.GIT_INDEX_FILE ||
    wslDistroForCommand(repoPath, options.wslDistro)
  ) {
    return undefined
  }
  const key = cowTemplateKey(repoPath, workspaceRoot)
  if (isCowTemplateMarkedIneligible(key)) {
    return undefined
  }
  const existing = cowTemplates.get(key)
  if (existing && !existing.retired) {
    return existing.headOid && existing.lockPath
      ? undefined
      : existing.ready.then(
          () => undefined,
          () => undefined
        )
  }
  return ensureCowTemplateForRepo(repoPath, workspaceRoot, baseRef, {
    admissionTier: 'background'
  }).then(
    () => undefined,
    () => undefined
  )
}
