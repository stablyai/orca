import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'

export const DEFAULT_MIRROR_LIMITS = {
  maxDepth: 8,
  maxFiles: 500,
  maxBytes: 16 * 1024 * 1024,
  maxDirs: 256,
  maxEntries: 2_000
} as const
export type MirrorLimits = Partial<Record<keyof typeof DEFAULT_MIRROR_LIMITS, number>>
export type MirrorBudget = {
  files: number
  bytes: number
  visitedDirs: number
  visitedEntries: number
  exhausted: boolean
}
export type MirrorScanContext = {
  geminiRoot: bridge.ExternalGeminiRoot
  budget: MirrorBudget
  platform: NodeJS.Platform
  limits?: MirrorLimits
}
export type ScannedMirrorEntry = {
  relPath: string
  srcPath: string
  realPath: string
  bytes?: Buffer
}
export type ScannedMirrorDir = {
  status: 'absent' | 'rejected' | 'error' | 'ok'
  files: ScannedMirrorEntry[]
  skipped: Set<string>
  rejected: Set<string>
  complete: boolean
  warnings: string[]
}

/** Streams an external directory via `opendir` with cycle detection and strict visit/file/byte caps. */
export async function scanMirrorDirBounded(
  ctx: MirrorScanContext,
  relRoot: string,
  srcRoot: string,
  mode: 'copy' | 'link' = 'copy'
): Promise<ScannedMirrorDir> {
  const { geminiRoot, budget, platform } = ctx
  const cap = { ...DEFAULT_MIRROR_LIMITS, ...ctx.limits }
  const out: ScannedMirrorDir = {
    status: 'absent',
    files: [],
    skipped: new Set(),
    rejected: new Set(),
    complete: true,
    warnings: []
  }
  const recordErr = (error: unknown, rel?: string) => {
    if (rel) {
      out.skipped.add(rel)
    }
    out.complete = false
    out.warnings.push(bridge.errorMessage(error))
  }
  const root = await bridge.validateExternalSource(geminiRoot, srcRoot, 'dir')
  if (root.status !== 'ok') {
    out.status = root.status
    out.complete = root.status !== 'error'
    if (root.status === 'rejected') {
      out.warnings.push(root.reason)
    } else if (root.status === 'error' && geminiRoot.status === 'ok') {
      out.warnings.push(bridge.errorMessage(root.error))
    }
    return out
  }
  out.status = 'ok'
  const visited = new Set<string>()
  const walk = async (relDir: string, srcDir: string, realDir: string, depth: number) => {
    if (budget.exhausted || depth > cap.maxDepth || budget.visitedDirs >= cap.maxDirs) {
      budget.exhausted = true
      return
    }
    const key = platform === 'win32' ? realDir.toLowerCase() : realDir
    if (visited.has(key)) {
      return
    }
    visited.add(key)
    budget.visitedDirs += 1
    const bufferSize = Math.max(1, Math.min(32, cap.maxEntries - budget.visitedEntries + 1))
    const dirHandle = await fs.opendir(srcDir, { bufferSize }).catch((e: unknown) => {
      recordErr(e)
      return null
    })
    if (!dirHandle) {
      return
    }
    try {
      while (!budget.exhausted) {
        const dirent = await dirHandle.read()
        if (!dirent) {
          break
        }
        if (budget.visitedEntries >= cap.maxEntries) {
          budget.exhausted = true
          break
        }
        budget.visitedEntries += 1
        if (bridge.isExcludedAntigravityProfileName(dirent.name)) {
          continue
        }
        const [relPath, srcPath] = [`${relDir}/${dirent.name}`, join(srcDir, dirent.name)]
        const check = await bridge.validateExternalSource(geminiRoot, srcPath, 'any')
        if (check.status !== 'ok') {
          if (check.status === 'rejected') {
            out.rejected.add(relPath)
            out.warnings.push(check.reason)
          } else if (check.status === 'error') {
            recordErr(check.error, relPath)
          }
          continue
        }
        if (check.kind === 'dir') {
          await walk(relPath, srcPath, check.realPath, depth + 1)
          continue
        }
        const remaining = cap.maxBytes - budget.bytes
        if (mode === 'copy' && check.info.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
          out.skipped.add(relPath)
          continue
        }
        if (budget.files >= cap.maxFiles || (mode === 'copy' && check.info.size > remaining)) {
          budget.exhausted = true
          break
        }
        if (mode === 'link') {
          budget.files += 1
          out.files.push({ relPath, srcPath, realPath: check.realPath })
          continue
        }
        const readLimit = Math.min(ANTIGRAVITY_SETTINGS_MAX_BYTES, remaining)
        const read = await bridge.readBoundedRegularOutcome(check.realPath, readLimit)
        if (read.status === 'error') {
          recordErr(read.error, relPath)
        } else if (read.status === 'oversize' && readLimit === ANTIGRAVITY_SETTINGS_MAX_BYTES) {
          out.skipped.add(relPath)
        } else if (read.status === 'ok' && budget.bytes + read.bytes.length <= cap.maxBytes) {
          budget.files += 1
          budget.bytes += read.bytes.length
          out.files.push({ relPath, srcPath, realPath: check.realPath, bytes: read.bytes })
        } else if (read.status === 'oversize' || read.status === 'ok') {
          budget.exhausted = true
          break
        }
      }
    } catch (e) {
      recordErr(e)
    } finally {
      await dirHandle.close().catch(() => undefined)
    }
  }
  await walk(relRoot, srcRoot, root.realPath, 0)
  out.complete &&= !budget.exhausted
  return out
}
