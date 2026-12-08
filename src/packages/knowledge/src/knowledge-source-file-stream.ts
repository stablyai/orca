import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, relative, resolve, sep } from 'node:path'
import type {
  KnowledgeSourceFrame,
  KnowledgeSourceRequest
} from '../../../shared/knowledge/knowledge-source-file'
import { KNOWLEDGE_UPLOAD_CHUNK_BYTES } from '../../../shared/knowledge/knowledge-attachment'
import { windowsFsPath } from '../../../main/wsl/filesystem/wsl-unc-drive-fs-path'
import { digestKnowledgeFile, iterateKnowledgeFile, knowledgeFileVersion } from './knowledge-files'

export async function* streamKnowledgeWorkspaceSource(
  source: KnowledgeSourceRequest,
  assertCurrent: () => void
): AsyncGenerator<Exclude<KnowledgeSourceFrame, { type: 'done' | 'error' }>> {
  assertCurrent()
  const logicalRoot = resolve(windowsFsPath(source.root))
  const requested = resolve(windowsFsPath(source.base), windowsFsPath(source.path))
  const selected = relative(logicalRoot, requested).split(sep).join('/')
  const root = await realpath(logicalRoot)
  const rootIdentity = await lstat(root, { bigint: true })
  const verifyRoot = async () => {
    assertCurrent()
    const current = await lstat(root, { bigint: true })
    if (
      (await realpath(logicalRoot)) !== root ||
      current.dev !== rootIdentity.dev ||
      current.ino !== rootIdentity.ino
    ) {
      throw new Error('Knowledge source workspace changed during attachment')
    }
  }
  const version = await knowledgeFileVersion(root, selected)
  const observed = await digestKnowledgeFile(root, selected)
  if (observed.hash !== source.sha256 || (await knowledgeFileVersion(root, selected)) !== version) {
    throw new Error('Knowledge source changed or does not match the observed SHA-256')
  }
  await verifyRoot()
  const filename = basename(requested)
  if (!filename || filename.length > 200) {
    throw new Error('Knowledge source filename exceeds its metadata limit')
  }
  yield { type: 'ready', size: observed.size, filename }
  const hash = createHash('sha256')
  let offset = 0
  for await (const bytes of iterateKnowledgeFile(root, selected, Number.MAX_SAFE_INTEGER, {
    chunkBytes: KNOWLEDGE_UPLOAD_CHUNK_BYTES,
    expectedVersion: version
  })) {
    await verifyRoot()
    hash.update(bytes)
    yield { type: 'chunk', offset, bytesBase64: bytes.toString('base64') }
    offset += bytes.length
  }
  if (offset !== observed.size || hash.digest('hex') !== source.sha256) {
    throw new Error('Knowledge source changed while attachment bytes were read')
  }
  await verifyRoot()
}
