import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  isGlobalRulesTargetId,
  type GlobalRulesTargetId
} from '../../shared/global-rules/global-rules-types'

export type ManagedCopyRecord = {
  targetPath: string
  sha256: string
  pendingSha256?: string
  updatedAtMs: number
}

export function isManagedCopyHashMatch(record: ManagedCopyRecord, hash: string): boolean {
  return (
    hash === record.sha256 || (record.pendingSha256 !== undefined && hash === record.pendingSha256)
  )
}

export type PendingStashRecord = {
  targetPath: string
  stashedPath: string
}

export type GlobalRulesManifest = {
  version: 1
  copies: Partial<Record<GlobalRulesTargetId, ManagedCopyRecord>>
  pendingStashes?: Partial<Record<GlobalRulesTargetId, PendingStashRecord>>
}

export function sha256Buffer(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseCopyRecord(value: unknown): ManagedCopyRecord | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (
    typeof value.targetPath === 'string' &&
    typeof value.sha256 === 'string' &&
    typeof value.updatedAtMs === 'number'
  ) {
    return {
      targetPath: value.targetPath,
      sha256: value.sha256,
      ...(typeof value.pendingSha256 === 'string' ? { pendingSha256: value.pendingSha256 } : {}),
      updatedAtMs: value.updatedAtMs
    }
  }
  return null
}

function parsePendingStashRecord(value: unknown): PendingStashRecord | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (typeof value.targetPath === 'string' && typeof value.stashedPath === 'string') {
    return { targetPath: value.targetPath, stashedPath: value.stashedPath }
  }
  return null
}

export async function readGlobalRulesManifest(manifestPath: string): Promise<GlobalRulesManifest> {
  try {
    const raw = await readFile(manifestPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (isPlainRecord(parsed) && parsed.version === 1 && isPlainRecord(parsed.copies)) {
      const copies: Partial<Record<GlobalRulesTargetId, ManagedCopyRecord>> = {}
      for (const [key, value] of Object.entries(parsed.copies)) {
        if (!isGlobalRulesTargetId(key)) {
          continue
        }
        const record = parseCopyRecord(value)
        if (record) {
          copies[key] = record
        }
      }
      const pendingStashes: Partial<Record<GlobalRulesTargetId, PendingStashRecord>> = {}
      if (isPlainRecord(parsed.pendingStashes)) {
        for (const [key, value] of Object.entries(parsed.pendingStashes)) {
          if (!isGlobalRulesTargetId(key)) {
            continue
          }
          const stash = parsePendingStashRecord(value)
          if (stash) {
            pendingStashes[key] = stash
          }
        }
      }
      return {
        version: 1,
        copies,
        ...(Object.keys(pendingStashes).length > 0 ? { pendingStashes } : {})
      }
    }
  } catch {
    // Missing or unreadable manifest falls back to empty ownership records.
  }
  return { version: 1, copies: {} }
}

export async function writeGlobalRulesManifest(
  manifestPath: string,
  manifest: GlobalRulesManifest
): Promise<void> {
  const dir = dirname(manifestPath)
  await mkdir(dir, { recursive: true })
  const tempPath = join(dir, `.orca-rule-links.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    await rename(tempPath, manifestPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function recordPendingStash(
  manifestPath: string,
  targetId: GlobalRulesTargetId,
  record: PendingStashRecord
): Promise<void> {
  const manifest = await readGlobalRulesManifest(manifestPath)
  manifest.pendingStashes = { ...manifest.pendingStashes, [targetId]: record }
  await writeGlobalRulesManifest(manifestPath, manifest)
}

export async function clearPendingStash(
  manifestPath: string,
  targetId: GlobalRulesTargetId
): Promise<void> {
  const manifest = await readGlobalRulesManifest(manifestPath)
  if (!manifest.pendingStashes?.[targetId]) {
    return
  }
  delete manifest.pendingStashes[targetId]
  if (Object.keys(manifest.pendingStashes).length === 0) {
    delete manifest.pendingStashes
  }
  await writeGlobalRulesManifest(manifestPath, manifest)
}
