import { join } from 'node:path'
import { openDirectory, type DirectoryHandle } from '../../../shared/open-directory'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'

export const DEFAULT_MIRROR_LIMITS = {
  maxDepth: 8,
  maxFiles: 500,
  maxBytes: 16 * 1024 * 1024,
  maxDirs: 256,
  maxEntries: 2_000,
  maxFileBytes: ANTIGRAVITY_SETTINGS_MAX_BYTES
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
  dev: bigint
  ino: bigint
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

/** Streams an external directory via `openDirectory` with recursion-stack cycle detection and strict caps. */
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
  const chargeConsumed = (bytes: number): boolean => {
    budget.bytes = Math.min(cap.maxBytes, budget.bytes + bytes)
    budget.exhausted ||= budget.bytes >= cap.maxBytes
    return budget.exhausted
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
  const scanRoot: bridge.ExternalGeminiRoot =
    geminiRoot.status === 'ok'
      ? {
          ...geminiRoot,
          excludedInodes: await bridge.collectExcludedCredentialInodes(geminiRoot.realPath)
        }
      : geminiRoot
  const ancestors = new Set<string>()
  const walk = async (relDir: string, srcDir: string, realDir: string, depth: number) => {
    if (budget.exhausted || depth > cap.maxDepth || budget.visitedDirs >= cap.maxDirs) {
      budget.exhausted = true
      return
    }
    const key = platform === 'win32' ? realDir.toLowerCase() : realDir
    if (ancestors.has(key)) {
      return
    }
    ancestors.add(key)
    budget.visitedDirs += 1
    const bufferSize = Math.max(1, Math.min(32, cap.maxEntries - budget.visitedEntries + 1))
    let dirHandle: DirectoryHandle | null = null
    try {
      dirHandle = await openDirectory(realDir, { bufferSize }).catch((e: unknown) => {
        recordErr(e, depth > 0 ? relDir : undefined)
        return null
      })
      if (!dirHandle) {
        return
      }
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
        if (bridge.isUnsafeRelativePath(relPath)) {
          out.rejected.add(relPath)
          continue
        }
        const check = await bridge.validateExternalSource(scanRoot, srcPath, 'any')
        if (check.status !== 'ok') {
          if (check.status === 'rejected') {
            out.rejected.add(relPath)
            out.warnings.push(check.reason)
          } else if (check.status === 'absent') {
            out.skipped.add(relPath)
            out.complete = false
          } else {
            recordErr(check.error, relPath)
          }
          continue
        }
        if (check.kind === 'dir') {
          await walk(relPath, srcPath, check.realPath, depth + 1)
          continue
        }
        if (mode === 'link') {
          if (budget.files >= cap.maxFiles) {
            budget.exhausted = true
            break
          }
          budget.files += 1
          const { dev, ino } = check.info
          out.files.push({ relPath, srcPath, realPath: check.realPath, dev, ino })
          continue
        }
        const remaining = cap.maxBytes - budget.bytes
        if (check.info.size > BigInt(cap.maxFileBytes)) {
          out.skipped.add(relPath)
          continue
        }
        const readLimit = remaining === 1 ? 0 : Math.min(cap.maxFileBytes, remaining - 1)
        if (budget.files >= cap.maxFiles || remaining <= 0 || check.info.size > BigInt(readLimit)) {
          budget.exhausted = true
          break
        }
        const read = await bridge.readBoundedRegularOutcome(check.realPath, readLimit, scanRoot)
        if (read.status === 'error') {
          recordErr(read.error, relPath)
          if (chargeConsumed(read.bytesConsumed)) {
            break
          }
        } else if (read.status === 'absent') {
          out.skipped.add(relPath)
          out.complete = false
        } else if (read.status === 'rejected') {
          out.rejected.add(relPath)
          out.warnings.push(read.reason)
          out.complete = false
        } else if (read.status === 'inconsistent' || read.status === 'oversize') {
          out.skipped.add(relPath)
          out.complete = false
          if (read.status === 'inconsistent') {
            out.warnings.push(read.reason)
          }
          if (
            chargeConsumed(read.bytesConsumed) ||
            (read.status === 'oversize' && readLimit < cap.maxFileBytes)
          ) {
            budget.exhausted = true
            break
          }
        } else if (budget.bytes + read.bytes.length <= cap.maxBytes) {
          budget.files += 1
          budget.bytes += read.bytes.length
          const { dev, ino, bytes } = read
          out.files.push({ relPath, srcPath, realPath: check.realPath, dev, ino, bytes })
        } else {
          budget.bytes = cap.maxBytes
          budget.exhausted = true
          break
        }
      }
    } catch (e) {
      recordErr(e, depth > 0 ? relDir : undefined)
    } finally {
      await dirHandle?.close().catch(() => undefined)
      ancestors.delete(key)
    }
  }
  await walk(relRoot, srcRoot, root.realPath, 0)
  out.complete &&= !budget.exhausted
  return out
}
