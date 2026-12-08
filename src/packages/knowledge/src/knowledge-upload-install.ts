import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { constants, lstatSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { publishFileWithoutOverwrite } from '../../../main/filesystem/atomic-file-publication'
import { syncDirectory } from '../../../main/filesystem/durable-file-write'
import { checkedKnowledgePath, digestKnowledgeFile } from './knowledge-files'
import {
  KnowledgePublicationConflict,
  knowledgePublicationPath
} from './knowledge-publication-files'
import type { KnowledgeUploadStore, KnowledgeUploadStage } from './knowledge-upload-store'

const stageSchema = lazyZodSchema(() =>
  z.strictObject({ path: z.string(), dev: z.string(), ino: z.string() })
)
const sameInode = (info: { dev: bigint; ino: bigint }, stage: KnowledgeUploadStage) =>
  String(info.dev) === stage.dev && String(info.ino) === stage.ino

export async function installKnowledgeUpload(
  root: string,
  change: KnowledgePublication['changes'][number],
  uploads: KnowledgeUploadStore,
  assertCurrent: () => void
): Promise<void> {
  const ref = change.blob
  if (!ref) {
    throw new Error('Knowledge upload publication reference is missing')
  }
  const row = uploads.assertReference(ref, change.path)
  const target = await knowledgePublicationPath(root, change.path)
  let stage: KnowledgeUploadStage | null = row.stage
    ? stageSchema.parse(JSON.parse(row.stage))
    : null
  let stagedPath: string | null = null
  if (stage) {
    const prefix = `${change.path}.orca-upload-`
    if (
      !stage.path.startsWith(prefix) ||
      !stage.path.endsWith('.tmp') ||
      !z.uuid().safeParse(stage.path.slice(prefix.length, -4)).success
    ) {
      throw new Error('Knowledge upload staging identity is invalid')
    }
    stagedPath = await checkedKnowledgePath(root, stage.path)
  }
  try {
    const info = await lstat(target, { bigint: true })
    if (stage && stagedPath && sameInode(info, stage) && info.nlink === 2n) {
      const held = await lstat(stagedPath, { bigint: true })
      if (
        !held.isFile() ||
        !sameInode(held, stage) ||
        held.nlink !== 2n ||
        held.size !== BigInt(ref.size)
      ) {
        throw new Error('Knowledge upload publication links changed; recovery review required')
      }
      assertCurrent()
      unlinkSync(stagedPath)
      await syncDirectory(dirname(target))
    }
    const observed = await digestKnowledgeFile(root, change.path)
    if (observed.hash !== ref.sha256 || observed.size !== ref.size) {
      throw new KnowledgePublicationConflict(change.path, null)
    }
    assertCurrent()
    uploads.stage(ref.uploadId, null)
    return
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  if (stage && stagedPath) {
    try {
      const info = await lstat(stagedPath, { bigint: true })
      if (!info.isFile() || !sameInode(info, stage) || info.nlink !== 1n) {
        throw new Error('Knowledge upload staging file changed; recovery review required')
      }
      const observed = await digestKnowledgeFile(root, stage.path)
      if (observed.hash !== ref.sha256 || observed.size !== ref.size) {
        stage = null
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      stage = null
    }
  }
  if (!stage) {
    const relative = `${change.path}.orca-upload-${randomUUID()}.tmp`
    stagedPath = await knowledgePublicationPath(root, relative)
    const handle = await open(
      stagedPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600
    )
    try {
      const info = await handle.stat({ bigint: true })
      stage = { path: relative, dev: String(info.dev), ino: String(info.ino) }
      assertCurrent()
      uploads.stage(ref.uploadId, stage)
      for (const bytes of uploads.chunks(ref.uploadId)) {
        assertCurrent()
        await handle.writeFile(bytes)
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    const observed = await digestKnowledgeFile(root, relative)
    if (observed.hash !== ref.sha256 || observed.size !== ref.size) {
      throw new Error('Knowledge upload staging hash mismatch')
    }
  }
  assertCurrent()
  await knowledgePublicationPath(root, change.path)
  const info = lstatSync(stagedPath!, { bigint: true })
  if (!info.isFile() || !sameInode(info, stage) || info.nlink !== 1n) {
    throw new Error('Knowledge upload staging identity changed before publication')
  }
  if (!publishFileWithoutOverwrite(stagedPath!, target)) {
    throw new KnowledgePublicationConflict(change.path, null)
  }
  unlinkSync(stagedPath!)
  await syncDirectory(dirname(target))
  const observed = await digestKnowledgeFile(root, change.path)
  if (observed.hash !== ref.sha256 || observed.size !== ref.size) {
    throw new Error('Knowledge retained upload changed during publication')
  }
  assertCurrent()
  uploads.stage(ref.uploadId, null)
}
