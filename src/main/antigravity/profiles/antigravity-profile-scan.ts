import type { Dir } from 'node:fs'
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
  const root = await bridge.validateExternalSource(geminiRoot, srcRoot, 'dir')
  if (root.status !== 'ok') {
    out.status = root.status
    out.complete = root.status === 'absent' || root.status === 'rejected'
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
    let dirHandle: Dir | null = null
    try {
      const bufferSize = Math.max(1, Math.min(32, cap.maxEntries - budget.visitedEntries + 1))
      dirHandle = await fs.opendir(srcDir, { bufferSize })
    } catch (e) {
      out.complete = false
      out.warnings.push(bridge.errorMessage(e))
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
        const name = dirent.name
        if (bridge.isExcludedAntigravityProfileName(name)) {
          continue
        }
        const [childRel, childSrc] = [`${relDir}/${name}`, join(srcDir, name)]
        const check = await bridge.validateExternalSource(geminiRoot, childSrc, 'any')
        if (check.status !== 'ok') {
          if (check.status === 'rejected') {
            out.rejected.add(childRel)
            out.warnings.push(check.reason)
          } else if (check.status === 'error') {
            out.skipped.add(childRel)
            out.complete = false
            out.warnings.push(bridge.errorMessage(check.error))
          }
          continue
        }
        if (check.kind === 'dir') {
          await walk(childRel, childSrc, check.realPath, depth + 1)
        } else if (mode === 'link') {
          if (budget.files >= cap.maxFiles) {
            budget.exhausted = true
            break
          }
          budget.files += 1
          out.files.push({ relPath: childRel, srcPath: childSrc, realPath: check.realPath })
        } else {
          const remaining = cap.maxBytes - budget.bytes
          if (check.info.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
            out.skipped.add(childRel)
          } else if (budget.files >= cap.maxFiles || check.info.size > remaining) {
            budget.exhausted = true
            break
          } else {
            const readLimit = Math.min(ANTIGRAVITY_SETTINGS_MAX_BYTES, remaining)
            const read = await bridge.readBoundedRegularOutcome(check.realPath, readLimit)
            if (read.status === 'ok') {
              if (budget.bytes + read.bytes.length > cap.maxBytes) {
                budget.exhausted = true
                break
              }
              budget.files += 1
              budget.bytes += read.bytes.length
              out.files.push({
                relPath: childRel,
                srcPath: childSrc,
                realPath: check.realPath,
                bytes: read.bytes
              })
            } else if (read.status === 'oversize') {
              if (readLimit < ANTIGRAVITY_SETTINGS_MAX_BYTES) {
                budget.exhausted = true
                break
              }
              out.skipped.add(childRel)
            } else if (read.status === 'error') {
              out.skipped.add(childRel)
              out.complete = false
              out.warnings.push(bridge.errorMessage(read.error))
            }
          }
        }
      }
    } catch (e) {
      out.complete = false
      out.warnings.push(bridge.errorMessage(e))
    } finally {
      await dirHandle.close().catch(() => undefined)
    }
  }
  await walk(relRoot, srcRoot, root.realPath, 0)
  out.complete &&= !budget.exhausted
  return out
}
