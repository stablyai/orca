import { chmod, constants, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import type { FileWriteResult } from '../../../../shared/file-write/file-write-disk-precondition'
import type { RuntimeTerminalFileGrants } from './file-grants'
import { MOBILE_FILE_READ_MAX_BYTES } from '../../files/file-preview-budget'
import { isMobileBinaryPath } from '../../files/mobile-file-kind'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import { openLocalTerminalArtifactGrant } from './local-artifact-read'
import {
  assertTerminalArtifactContentUnchanged,
  assertTerminalFileGrantFresh,
  readFileHandleBufferBounded,
  terminalFileStatIdentity
} from './artifact-integrity'
import { statLocalTerminalArtifact } from './artifact-stat'
import { runSerializedLocalFileWrite } from '../../../filesystem/local-file-io/local-disk-write-precondition'

export async function writeTerminalArtifactFile(
  grants: Pick<RuntimeTerminalFileGrants, 'requireTerminalFileGrant' | 'refreshTerminalFileGrant'>,
  worktreeSelector: string,
  grantId: string,
  absolutePath: string,
  content: string,
  clientId?: string,
  allowLegacyConversion?: boolean
): Promise<FileWriteResult> {
  if (Buffer.byteLength(content, 'utf8') > MOBILE_FILE_READ_MAX_BYTES) {
    throw new Error('file_too_large')
  }
  const { grant } = await grants.requireTerminalFileGrant(
    worktreeSelector,
    grantId,
    absolutePath,
    clientId
  )
  if (isMobileBinaryPath(basename(grant.absolutePath))) {
    throw new Error('binary_file')
  }
  // Separate grants (and editor saves) would otherwise both pass the content check before either renames.
  return runSerializedLocalFileWrite(
    grant.absolutePath,
    async () => {
      let originalMode: number | null = null
      let legacyText = false
      const handle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
      try {
        const fileStats = await handle.stat()
        originalMode = fileStats.mode
        if (fileStats.isDirectory()) {
          throw new Error('Cannot write to a directory')
        }
        if (fileStats.size > MOBILE_FILE_READ_MAX_BYTES) {
          throw new Error('file_too_large')
        }
        assertTerminalFileGrantFresh(grant, fileStats)
        const buffer = await readFileHandleBufferBounded(handle, MOBILE_FILE_READ_MAX_BYTES + 1)
        assertTerminalArtifactContentUnchanged(grant, buffer)
        if (isBinaryBuffer(buffer)) {
          throw new Error('binary_file')
        }
        legacyText = !isUtf8(buffer)
      } finally {
        await handle.close()
      }
      if (legacyText && allowLegacyConversion !== true) {
        // Why: a refusal envelope is the only signal older phones recognize as not-saved.
        throw new Error('not_utf8')
      }
      const tempPath = join(
        dirname(grant.absolutePath),
        `.${basename(grant.absolutePath)}.${randomUUID()}.tmp`
      )
      try {
        await writeFile(tempPath, content, { encoding: 'utf-8', flag: 'wx' })
        if (typeof originalMode === 'number') {
          await chmod(tempPath, originalMode & 0o7777)
        }
        const freshHandle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
        try {
          assertTerminalFileGrantFresh(grant, await freshHandle.stat())
          assertTerminalArtifactContentUnchanged(
            grant,
            await readFileHandleBufferBounded(freshHandle, MOBILE_FILE_READ_MAX_BYTES + 1)
          )
        } finally {
          await freshHandle.close()
        }
        await rename(tempPath, grant.absolutePath)
        const committed = await statLocalTerminalArtifact(grant.absolutePath)
        grant.statIdentity = terminalFileStatIdentity(committed.stats)
        grant.contentDigest = committed.contentDigest
        grant.contentBlocks = committed.contentBlocks
        grants.refreshTerminalFileGrant(grant)
        return { ok: true }
      } finally {
        await rm(tempPath, { force: true }).catch(() => {})
      }
    },
    () => {
      throw new Error('terminal_file_grant_stale')
    }
  )
}
