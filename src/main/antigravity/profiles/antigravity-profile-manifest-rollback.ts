import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'

export type PriorOwnedCopy = { bytes: Buffer; mode: number }
export type WrittenCopyRecord = {
  rel: string
  relRoot?: string
  nextHash: string
  prior: PriorOwnedCopy | null
}
export type RollbackLinkContext = {
  initialManifest: Readonly<mirror.BridgeManifest>
  extCtx: mirror.ExternalBridgeContext
  dirRoots: readonly string[]
}
export type RollbackFailure = { rel: string; error: unknown }
export class RollbackBudgetError extends Error {}

const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const isRO = (m: number) => (m & 0o222) === 0
const wModeFor = (m: number) => (isRO(m) && process.platform === 'win32' ? 0o600 : m)
const errCode = (e: unknown) =>
  typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
const normLink = (p: string, platform: NodeJS.Platform) =>
  platform === 'win32' ? p.replace(/^\\\\\?\\|[\\/]+$/g, '').toLowerCase() : resolve(p)
const ignoreEnoent = (e: unknown) => (errCode(e) === 'ENOENT' ? undefined : Promise.reject(e))

async function rollbackWrittenCopies(dir: string, records: readonly WrittenCopyRecord[]) {
  const failures: RollbackFailure[] = []
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i]
    const target = bridge.joinRel(dir, rec.rel)
    let restoreRoMode: number | null = null
    try {
      await paths.assertContainedNonSymlinkPath(dir, dirname(target))
      const info = await lstatIfPresent(target)
      if (!info || info.isSymbolicLink() || !info.isFile()) {
        continue
      }
      const live = await paths.readRegularNoFollowBounded(target, ANTIGRAVITY_SETTINGS_MAX_BYTES)
      if (sha256Hex(live) !== rec.nextHash) {
        continue
      }
      if (info.nlink <= 1n && isRO(Number(info.mode))) {
        restoreRoMode = Number(info.mode & 0o777n)
        await fs.chmod(target, 0o600)
      }
      if (rec.prior === null) {
        await fs.rm(target, { force: true })
        await mirror.pruneEmptyManagedDirs(dir, rec.relRoot, rec.rel)
      } else {
        await paths.writeDurableFile(target, rec.prior.bytes, wModeFor(rec.prior.mode || 0o600))
        if (isRO(rec.prior.mode)) {
          await fs.chmod(target, rec.prior.mode)
        }
      }
    } catch (error) {
      if (restoreRoMode !== null) {
        await fs.chmod(target, restoreRoMode).catch(() => undefined)
      }
      failures.push({ rel: rec.rel, error })
    }
  }
  return failures
}

async function rollbackCreatedPosixLinks(
  dir: string,
  manifest: mirror.BridgeManifest,
  linkCtx: RollbackLinkContext
) {
  const failures: RollbackFailure[] = []
  const { userGemini, geminiRoot, platform } = linkCtx.extCtx
  const normRel = (base: string, rel: string) => normLink(bridge.joinRel(base, rel), platform)
  for (const [rel, val] of Object.entries(manifest)) {
    if (val !== mirror.MANIFEST_LINK_VALUE || linkCtx.initialManifest[rel] !== undefined) {
      continue
    }
    const relRoot = linkCtx.dirRoots.find((r) => mirror.isCanonicalSubtreeRelPath(rel, r))
    const target = bridge.joinRel(dir, rel)
    try {
      await paths.assertContainedNonSymlinkPath(dir, dirname(target))
      if (!(await lstatIfPresent(target))?.isSymbolicLink()) {
        continue
      }
      const raw = await fs.readlink(target).then(
        (dest) => resolve(dirname(target), dest),
        (e: unknown) =>
          isDefinitiveAbsence(e) || errCode(e) === 'EINVAL' ? null : Promise.reject(e)
      )
      const rawNorm = raw === null ? null : normLink(raw, platform)
      const matches =
        rawNorm !== null &&
        (rawNorm === normRel(userGemini, rel) ||
          (geminiRoot.status === 'ok' && rawNorm === normRel(geminiRoot.realPath, rel)))
      if (!matches) {
        continue
      }
      await fs.unlink(target).catch(ignoreEnoent)
      await mirror.pruneEmptyManagedDirs(dir, relRoot, rel)
    } catch (error) {
      failures.push({ rel, error })
    }
  }
  return failures
}

/** Saves modified manifest entries or conditionally rolls back copies and new POSIX links; surfaces incomplete recovery. */
export async function saveManifestOrRollback(
  dir: string,
  manifest: mirror.BridgeManifest,
  beforeJson: string,
  writtenCopies: readonly WrittenCopyRecord[],
  primaryError?: unknown,
  linkCtx?: RollbackLinkContext
) {
  if (JSON.stringify(manifest) === beforeJson) {
    return
  }
  try {
    await mirror.saveBridgeManifest(dir, manifest)
  } catch (saveError) {
    const failures = [
      ...(await rollbackWrittenCopies(dir, writtenCopies)),
      ...(linkCtx ? await rollbackCreatedPosixLinks(dir, manifest, linkCtx) : [])
    ]
    if (failures.length === 0 && primaryError === undefined) {
      throw saveError
    }
    const saveMsg = bridge.errorMessage(saveError)
    const base =
      primaryError !== undefined
        ? `${bridge.errorMessage(primaryError)}; failed to save bridge manifest: ${saveMsg}`
        : `Failed to save bridge manifest: ${saveMsg}`
    const suffix = failures.length
      ? `; incomplete rollback for ${failures.map((f) => `${f.rel} (${bridge.errorMessage(f.error)})`).join(', ')}`
      : ''
    const errors = [
      ...(primaryError !== undefined ? [primaryError] : []),
      saveError,
      ...failures.map((f) => f.error)
    ]
    throw new AggregateError(errors, `${base}${suffix}`)
  }
}
