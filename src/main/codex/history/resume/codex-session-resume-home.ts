import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import {
  getRuntimePathBasename,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../shared/file-access/cross-platform-path'
import { listCodexSessionRolloutFilesIncrementally } from '../rollouts/codex-session-file-listing'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

// Only the dated rollout layout may establish credential provenance.
const CLAIMED_CODEX_ROLLOUT_TAIL = String.raw`\d{4}/\d{2}/\d{2}/rollout-[^/]+\.jsonl(?:\.zst)?`
const TRUSTED_CODEX_ROLLOUT_TAIL = String.raw`\d{4}/\d{2}/\d{2}/rollout-[^/:]+\.jsonl(?:\.zst)?`
const ROLLOUT_RELATIVE_PATH = new RegExp(`^${TRUSTED_CODEX_ROLLOUT_TAIL}$`)
// Match the case folding used for trusted Windows homes.
const CODEX_ROLLOUT_LAYOUT_PATH = new RegExp(`(?:^|/)sessions/${CLAIMED_CODEX_ROLLOUT_TAIL}$`, 'i')

/** Unverified provenance starts fresh; claimed Codex layout controls the rejection notice. */
export type CodexSessionResumePreparation =
  | {
      outcome: 'resume'
      codexHomePath: string
      reconcileSharedRuntimeAuth?: boolean
      windowsRestartKeptOldAccount?: boolean
      /** Releases the checked homes' writer coordination lock once the replacement launches. */
      releaseWindowsWriterHold?: () => Promise<void>
      /** Synchronous pre-dispatch check verifying selection and owner eligibility on fresh dispatch. */
      validateDispatch?: (launchCodexHomePath: string | null) => void
    }
  | { outcome: 'fresh'; claimedCodexProvenance: boolean }

// Only fold extended drive paths; reject device namespaces and extended UNC paths.
function toCodexTrustedPathComparisonCopy(filePath: string): string | null {
  if (filePath.startsWith('\\\\.\\')) {
    return null
  }
  return filePath.startsWith('\\\\?\\')
    ? (filePath.match(/^\\\\\?\\([A-Za-z]:[\\/][\s\S]*)$/)?.[1] ?? null)
    : filePath
}

/** Returns the `YYYY/MM/DD/rollout-*.jsonl` tail, or null outside the dated layout. */
export function codexDatedRolloutRelativePath(
  sessionsRoot: string,
  filePath: string
): string | null {
  const comparisonSessionsRoot = toCodexTrustedPathComparisonCopy(sessionsRoot)
  const comparisonFilePath = toCodexTrustedPathComparisonCopy(filePath)
  if (!comparisonSessionsRoot || !comparisonFilePath) {
    return null
  }
  // Windows-syntax suffixes come back with `/` separators; POSIX keeps `\` as a name byte.
  const relativePath = relativePathInsideRoot(comparisonSessionsRoot, comparisonFilePath)
  return relativePath && ROLLOUT_RELATIVE_PATH.test(relativePath) ? relativePath : null
}

const isRegularFile = (filePath: string): Promise<boolean> =>
  lstat(filePath).then(
    (entry) => entry.isFile(),
    () => false
  )

async function resolveExistingRolloutPath(
  transcriptPath: string,
  fileIsRegular: (filePath: string) => boolean | Promise<boolean>
): Promise<string | null> {
  const plainPath = transcriptPath.replace(/\.zst$/, '')
  if (await fileIsRegular(plainPath)) {
    return plainPath
  }
  const compressedPath = `${plainPath}.zst`
  return (await fileIsRegular(compressedPath)) ? compressedPath : null
}

async function resolveTrustedCodexSessionResume(args: {
  transcriptPath: string | undefined
  trustedCodexHomes: readonly string[]
  canonicalHomes?: () => readonly string[]
  fileIsRegular?: (filePath: string) => boolean
}): Promise<{ homePath: string; transcriptPath: string } | null> {
  const persistedPath = args.transcriptPath?.trim()
  if (!persistedPath) {
    return null
  }

  for (const homePath of args.trustedCodexHomes) {
    const sessionsRoot = join(homePath, 'sessions')
    if (!codexDatedRolloutRelativePath(sessionsRoot, persistedPath)) {
      continue
    }
    const transcriptPath = await resolveExistingRolloutPath(
      persistedPath,
      args.fileIsRegular ?? isRegularFile
    )
    if (transcriptPath) {
      if (args.fileIsRegular) {
        return { homePath, transcriptPath }
      }
      const root = await realpath(sessionsRoot).catch(() => null)
      return root && (await resolvePhysicalRollout(transcriptPath, root))
        ? { homePath, transcriptPath }
        : null
    }
  }
  return args.fileIsRegular
    ? null
    : resolveCanonicalCodexSessionResume(
        persistedPath,
        args.canonicalHomes ? args.canonicalHomes() : args.trustedCodexHomes
      )
}

function isLocalAbsolutePath(path: string): boolean {
  return process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(path) : isAbsolute(path)
}

export function trustedCodexResumeHomes(
  runtimeHome: { getHostCodexHomePathsForSessionDiscovery(): string[] },
  systemHomePath: string
): string[] {
  // Import-only history sources cannot become CODEX_HOME or bypass account auth.
  return [systemHomePath, ...runtimeHome.getHostCodexHomePathsForSessionDiscovery()]
}

export async function resolveTrustedCodexSessionResumeHome(args: {
  transcriptPath: string | undefined
  trustedCodexHomes: readonly string[]
  fileIsRegular?: (filePath: string) => boolean
}): Promise<string | null> {
  return (await resolveTrustedCodexSessionResume(args))?.homePath ?? null
}

/** Recognize rejected Codex provenance even under a removed or untrusted home. */
export function claimsCodexRolloutLayout(transcriptPath: string | undefined): boolean {
  const persistedPath = transcriptPath?.trim()
  if (!persistedPath) {
    return false
  }
  return CODEX_ROLLOUT_LAYOUT_PATH.test(
    isWindowsAbsolutePathLike(persistedPath) ? persistedPath.replace(/\\/g, '/') : persistedPath
  )
}

export async function resolveCodexSessionResumeProvenance(
  args: Parameters<typeof findTrustedCodexSessionResume>[0]
): Promise<
  | { outcome: 'resume'; homePath: string; transcriptPath: string }
  | { outcome: 'fresh'; claimedCodexProvenance: boolean }
> {
  const sessionSource = await findTrustedCodexSessionResume(args)
  return sessionSource
    ? { outcome: 'resume', ...sessionSource }
    : { outcome: 'fresh', claimedCodexProvenance: claimsCodexRolloutLayout(args.transcriptPath) }
}

// The winning home selects credentials; never let settings order choose the account.
function rankTrustedCodexHomesForRescan(
  args: {
    trustedCodexHomes: readonly string[]
    getSelectedAccountCodexHome: () => string | null
    systemCodexHomePath: string | null
    sharedRuntimeCodexHomePath: string | null
  },
  selectedAccountHome = args.getSelectedAccountCodexHome()
): string[] {
  const toComparisonHome = (value: string | null | undefined): string | null => {
    const trimmed = value?.trim()
    return trimmed ? normalizeRuntimePathForComparison(trimmed) : null
  }
  const selectedComparison = toComparisonHome(selectedAccountHome)
  const systemComparison = toComparisonHome(args.systemCodexHomePath)
  const sharedRuntimeComparison = toComparisonHome(args.sharedRuntimeCodexHomePath)
  const rankOf = (comparisonHome: string): number => {
    if (selectedComparison && comparisonHome === selectedComparison) {
      return 0
    }
    // Codex refreshes the system home directly, so prefer it after the selected account.
    if (systemComparison && comparisonHome === systemComparison) {
      return 1
    }
    // Prefer the shared mirror so system-default resumes can migrate into the system home.
    return sharedRuntimeComparison && comparisonHome === sharedRuntimeComparison ? 2 : 3
  }
  return args.trustedCodexHomes
    .map((homePath) => ({ homePath, comparisonHome: normalizeRuntimePathForComparison(homePath) }))
    .sort(
      (left, right) =>
        rankOf(left.comparisonHome) - rankOf(right.comparisonHome) ||
        (left.comparisonHome < right.comparisonHome
          ? -1
          : left.comparisonHome > right.comparisonHome
            ? 1
            : 0)
    )
    .map((entry) => entry.homePath)
}

function isSelectedAccountHome(selectedAccountHome: string | null, homePath: string): boolean {
  return (
    selectedAccountHome !== null &&
    normalizeRuntimePathForComparison(selectedAccountHome) ===
      normalizeRuntimePathForComparison(homePath)
  )
}

// Only definitive absence may skip the selected account; transient errors risk wrong credentials.
async function sessionsTreeIsPresent(
  sessionsRoot: string,
  isSelectedAccount: boolean
): Promise<boolean> {
  try {
    await stat(sessionsRoot)
    return true
  } catch (error) {
    if (isSelectedAccount && !isDefinitiveAbsence(error)) {
      throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: error })
    }
    return false
  }
}

async function resolvePhysicalRollout(path: string, root: string): Promise<boolean> {
  const rollout = await realpath(path).catch(() => null)
  return (
    rollout !== null && ROLLOUT_RELATIVE_PATH.test(relative(root, rollout).split(sep).join('/'))
  )
}

async function resolveCanonicalCodexSessionResume(
  persistedPath: string,
  trustedHomes: readonly string[]
): Promise<{ homePath: string; transcriptPath: string } | null> {
  const comparisonPath = toCodexTrustedPathComparisonCopy(persistedPath)
  if (!comparisonPath || !isLocalAbsolutePath(comparisonPath)) {
    return null
  }
  for (const homePath of trustedHomes) {
    // Probing an unrelated UNC root can start WSL, and a native drive path cannot name its files.
    if (!isLocalAbsolutePath(homePath)) {
      continue
    }
    const sessionsRoot = join(homePath, 'sessions')
    const root = await realpath(sessionsRoot).catch(() => null)
    const tail = root && codexDatedRolloutRelativePath(root, persistedPath)
    const transcriptPath =
      tail && (await resolveExistingRolloutPath(join(sessionsRoot, tail), isRegularFile))
    if (root && transcriptPath && (await resolvePhysicalRollout(transcriptPath, root))) {
      return { homePath, transcriptPath }
    }
  }
  return null
}

export async function findTrustedCodexSessionResume(args: {
  sessionId: string
  transcriptPath: string | undefined
  trustedCodexHomes: readonly string[]
  getSelectedAccountCodexHome: () => string | null
  systemCodexHomePath: string | null
  sharedRuntimeCodexHomePath: string | null
  fileIsRegular?: (filePath: string) => boolean
  listSessionFiles?: (sessionsRoot: string) => AsyncIterable<string>
}): Promise<{ homePath: string; transcriptPath: string } | null> {
  if (args.transcriptPath?.trim()) {
    // Rejected provenance must not fall back to a same-ID rollout under another account.
    return resolveTrustedCodexSessionResume({
      ...args,
      canonicalHomes: () => rankTrustedCodexHomesForRescan(args)
    })
  }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(args.sessionId)) {
    return null
  }

  const selectedAccountHome = args.getSelectedAccountCodexHome()
  const selectedSessionsRoot = selectedAccountHome
    ? normalizeRuntimePathForComparison(join(selectedAccountHome, 'sessions'))
    : null
  const listSessionFiles =
    args.listSessionFiles ??
    ((sessionsRoot: string) =>
      listCodexSessionRolloutFilesIncrementally(
        sessionsRoot,
        { batchSize: 64, yieldMs: 0 },
        (_directoryPath, error) => {
          if (
            selectedSessionsRoot === normalizeRuntimePathForComparison(sessionsRoot) &&
            !isDefinitiveAbsence(error)
          ) {
            throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: error })
          }
        }
      ))
  const expectedSuffix = `-${args.sessionId}.jsonl`.toLowerCase()
  const seenHomes = new Set<string>()
  for (const homePath of rankTrustedCodexHomesForRescan(args, selectedAccountHome)) {
    const comparisonHome = normalizeRuntimePathForComparison(homePath)
    if (seenHomes.has(comparisonHome)) {
      continue
    }
    seenHomes.add(comparisonHome)
    const sessionsRoot = join(homePath, 'sessions')
    if (
      !args.listSessionFiles &&
      !(await sessionsTreeIsPresent(
        sessionsRoot,
        isSelectedAccountHome(selectedAccountHome, homePath)
      ))
    ) {
      continue
    }
    for await (const filePath of listSessionFiles(sessionsRoot)) {
      const plainFilePath = filePath.endsWith('.jsonl.zst')
        ? filePath.slice(0, -'.zst'.length)
        : filePath
      // The entry proves the compressed file exists; only probe its preferred plain sibling.
      const preferredFilePath =
        plainFilePath !== filePath && (await (args.fileIsRegular ?? isRegularFile)(plainFilePath))
          ? plainFilePath
          : filePath
      const plainFileName = getRuntimePathBasename(preferredFilePath)
        .toLowerCase()
        .replace(/\.zst$/, '')
      if (
        codexDatedRolloutRelativePath(sessionsRoot, preferredFilePath) &&
        plainFileName.endsWith(expectedSuffix)
      ) {
        return { homePath, transcriptPath: preferredFilePath }
      }
    }
  }
  return null
}
