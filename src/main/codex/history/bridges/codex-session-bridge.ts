import { lstatSync, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { listCodexSessionRolloutFilesIncrementally } from '../rollouts/codex-session-file-listing'
import type { CodexSessionBridgeIncrementalOptions } from '../rollouts/codex-session-file-listing'
import { legacyCopyLocks } from './codex-legacy-session-copy-lock-holder'
import {
  protectLegacySessionCopy,
  swapLegacySessionCopy,
  type LegacySessionCopyReadBudget
} from './codex-legacy-session-copy'
import {
  legacySessionCopyMarkerPath,
  parseLegacyCopiedSessionMarker,
  type LegacyCopiedSessionMarker
} from './codex-legacy-session-copy-marker'
import {
  bridgeSystemCodexSessionFile,
  normalizeMarkerName,
  readManagedDirectorySnapshot,
  type ManagedDirectorySnapshot
} from './codex-session-bridge-target'

// Legacy copies a background pass may read to check them against their sources.
const LEGACY_COPY_READ_BUDGET_BYTES = 64 * 1024 * 1024

export type LegacyCopiedCodexSessionBridgeScanPreference = {
  sourcePath: string
  preferManagedCopy: boolean
  sourceSkipBytes: number | null
}

export type CodexSessionBridgeSummary = {
  scannedFiles: number
  linkedFiles: number
}

let backgroundSessionBridgeTask: Promise<void> | null = null

export function startSystemCodexSessionBridgeInBackground(
  options: CodexSessionBridgeIncrementalOptions = {},
  sourceCodexHomePath?: string
): Promise<void> {
  if (backgroundSessionBridgeTask) {
    return backgroundSessionBridgeTask
  }
  const task = syncSystemCodexSessionsIntoManagedHomeIncrementally(options, sourceCodexHomePath)
    .catch((error: unknown) => {
      console.warn('[codex-session-bridge] Background session bridge failed:', error)
    })
    .then(() => undefined)
  backgroundSessionBridgeTask = task
  void task.finally(() => {
    if (backgroundSessionBridgeTask === task) {
      backgroundSessionBridgeTask = null
    }
  })
  return task
}

export async function syncSystemCodexSessionsIntoManagedHomeIncrementally(
  options: CodexSessionBridgeIncrementalOptions = {},
  sourceCodexHomePath?: string
): Promise<CodexSessionBridgeSummary> {
  const systemSessionsRoot = join(sourceCodexHomePath || getSystemCodexHomePath(), 'sessions')
  if (!(await pathExists(systemSessionsRoot))) {
    return { scannedFiles: 0, linkedFiles: 0 }
  }

  const managedHome = resolveOrcaManagedCodexHomePath()
  const managedSessionsRoot = join(managedHome, 'sessions')
  const summary: CodexSessionBridgeSummary = { scannedFiles: 0, linkedFiles: 0 }
  const readBudget: LegacySessionCopyReadBudget = {
    bytes: LEGACY_COPY_READ_BUDGET_BYTES,
    limit: LEGACY_COPY_READ_BUDGET_BYTES
  }
  const hasLegacyCopies = await pathExists(join(managedHome, '.orca-session-copies'))
  let currentDir: ManagedDirectorySnapshot | null = null
  try {
    for await (const sourcePath of listCodexSessionRolloutFilesIncrementally(
      systemSessionsRoot,
      options
    )) {
      summary.scannedFiles += 1
      const relativePath = relative(systemSessionsRoot, sourcePath)
      const targetPath = join(managedSessionsRoot, relativePath)
      const managedDir = dirname(targetPath)
      if (currentDir?.dirPath !== managedDir) {
        currentDir = await readManagedDirectorySnapshot(
          managedHome,
          managedDir,
          dirname(relativePath),
          hasLegacyCopies
        )
      }
      const fileName = basename(targetPath)
      const hasMarker =
        hasLegacyCopies &&
        (currentDir.markerNames === null ||
          currentDir.markerNames.has(normalizeMarkerName(fileName)))
      const bridged = await bridgeSystemCodexSessionFile({
        managedHome,
        sourcePath,
        targetPath,
        relativePath,
        fileName,
        currentDir,
        hasMarker
      })
      if (bridged === 'existing') {
        if (
          hasMarker &&
          (currentDir.markerNames !== null ||
            (await pathExists(legacySessionCopyMarkerPath(managedHome, relativePath))))
        ) {
          // Past the read budget a copy waits for a later pass; only its marker is hidden from older builds.
          await (readBudget.exhausted
            ? protectLegacySessionCopy({ managedHome, relativePath })
            : swapLegacySessionCopy({
                managedHome,
                relativePath,
                expectedSourcePath: sourcePath,
                readBudget
              }))
        }
      } else if (bridged) {
        summary.linkedFiles += 1
      }
    }
  } finally {
    // The pass's last window lets go now rather than at its timer.
    await legacyCopyLocks.releaseIfIdle()
  }
  return summary
}

const pathExists = (filePath: string): Promise<boolean> =>
  stat(filePath).then(
    () => true,
    () => false
  )

/** Keep resume scans coherent until legacy copies can be replaced with links. */
export function getLegacyCopiedCodexSessionBridgeScanPreference(
  sessionFilePath: string
): LegacyCopiedCodexSessionBridgeScanPreference | null {
  const managedSessionsRoot = join(getOrcaManagedCodexHomePath(), 'sessions')
  const relativePath = relative(managedSessionsRoot, sessionFilePath)
  if (
    relativePath === '' ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return null
  }
  const marker = readLegacyCopiedSessionMarker(relativePath)
  if (!marker) {
    return null
  }

  let targetMatchesMarker = false
  let sourceMatchesMarker = false
  try {
    targetMatchesMarker = fileStatsMatchMarker(lstatSync(sessionFilePath), marker, 'target')
  } catch {}
  try {
    sourceMatchesMarker = fileStatsMatchMarker(lstatSync(marker.sourcePath), marker, 'source')
  } catch {}

  return {
    // Kept markers spell the source with `/./`; skip-byte lookups key on the listed spelling.
    sourcePath: normalize(marker.sourcePath),
    // Legacy copies share a prefix with their source; scan one full log until they become linked.
    preferManagedCopy: !targetMatchesMarker || sourceMatchesMarker,
    sourceSkipBytes: !targetMatchesMarker && !sourceMatchesMarker ? marker.sourceSize : null
  }
}

function readLegacyCopiedSessionMarker(relativePath: string): LegacyCopiedSessionMarker | null {
  try {
    return parseLegacyCopiedSessionMarker(
      readFileSync(
        legacySessionCopyMarkerPath(getOrcaManagedCodexHomePath(), relativePath),
        'utf-8'
      )
    )
  } catch {
    return null
  }
}

function fileStatsMatchMarker(
  stat: { size: number; mtimeMs: number },
  marker: LegacyCopiedSessionMarker,
  kind: 'source' | 'target'
): boolean {
  const expectedSize = kind === 'source' ? marker.sourceSize : marker.targetSize
  const expectedMtimeMs = kind === 'source' ? marker.sourceMtimeMs : marker.targetMtimeMs
  return stat.size === expectedSize && stat.mtimeMs === expectedMtimeMs
}
