import type { PickedMobileFile } from '../platform/media-picking/media-picker-contract'
import { decodeBase64Bytes, encodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  childPathOf,
  explorerCreate,
  type ExplorerTarget
} from './explorer/mobile-file-explorer-mutations'
import { uploadStagedFile, uploadStagedFileAsCopy } from './explorer/mobile-file-explorer-upload'
import { isFileExistsErrorMessage } from './mutation-ownership/file-exists-error'

// One path segment: no separators, and never . or .. which would leave the folder.
function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/\0]/g, '_').trim()
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'shared-file' : cleaned
}

function rethrowUnlessExists(error: unknown): void {
  if (!(error instanceof Error && isFileExistsErrorMessage(error.message))) {
    throw error
  }
}

// Saves a file into a workspace folder, made if missing, and resolves its workspace-relative path.
// A taken name becomes "paper copy.pdf", as the file explorer names it; nothing is overwritten.
export async function saveMobileWorkspaceFile(
  client: RpcClient,
  target: ExplorerTarget,
  directory: string,
  file: PickedMobileFile
): Promise<string> {
  const bytes = decodeBase64Bytes(file.base64)
  const staged = {
    name: safeFileName(file.name),
    byteLength: bytes.byteLength,
    read: async (offset: number, length: number) => ({
      base64: encodeBase64Bytes(bytes.subarray(offset, offset + length)),
      eof: offset + length >= bytes.byteLength
    }),
    keepAlive: async () => {},
    release: async () => {}
  }
  const events = { progress: () => {} }
  await explorerCreate
    .send(client, { target, parent: '', name: directory, kind: 'folder' })
    .catch(rethrowUnlessExists)
  const relativePath = childPathOf(directory, staged.name)
  try {
    await uploadStagedFile(client, target, staged, relativePath, events)
    return relativePath
  } catch (error) {
    rethrowUnlessExists(error)
    return uploadStagedFileAsCopy(client, target, staged, directory, events)
  }
}
