import { constants, type FileHandle } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  RuntimeTerminalFileGrants,
  type RuntimeTerminalFileGrantHost,
  type TerminalFileGrant
} from './file-grants'
import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult,
  RuntimeFileReadResult
} from '../../../../shared/file-content/runtime-file-read'
import type { RuntimeTerminalPathResolution } from '../../../../shared/terminal/runtime-terminal-file-path'
import {
  assertTerminalFileGrantFresh,
  canonicalPathForArtifactComparison,
  truncateMobileFilePreview
} from './artifact-integrity'
import {
  openLocalTerminalArtifactGrant,
  readLocalTerminalArtifactFileFromHandle,
  readLocalTerminalArtifactPreviewFromHandle,
  readLocalTerminalArtifactRangeFromHandle
} from './local-artifact-read'
import { statLocalTerminalArtifact } from './artifact-stat'
import { guardRuntimeLinkedRead } from '../../files/file-target'
import { assertPreviewWithinTransportBudget } from '../../files/file-preview-budget'
import { isMobileBinaryPath } from '../../files/mobile-file-kind'
import { writeTerminalArtifactFile } from './artifact-write'

function openGrantToRead(grant: TerminalFileGrant, forSave?: boolean): Promise<FileHandle> {
  return guardRuntimeLinkedRead(
    grant.absolutePath,
    () => openLocalTerminalArtifactGrant(grant, constants.O_RDONLY),
    { forSave }
  )
}

export class RuntimeTerminalArtifacts {
  private readonly grants: RuntimeTerminalFileGrants

  constructor(host: RuntimeTerminalFileGrantHost) {
    this.grants = new RuntimeTerminalFileGrants(host)
  }

  async resolveAbsoluteFileGrant(args: {
    worktreeId: string
    absolutePath: string
    clientId?: string
    forSave?: boolean
  }): Promise<RuntimeTerminalPathResolution> {
    // Why: the grant binds the canonical path so later reads cannot be redirected through a symlink.
    const { canonicalPath, stats, contentDigest, contentBlocks, binary } =
      await guardRuntimeLinkedRead(
        args.absolutePath,
        async () => {
          const canonicalPath = await canonicalPathForArtifactComparison(args.absolutePath)
          return { canonicalPath, ...(await statLocalTerminalArtifact(canonicalPath)) }
        },
        { forSave: args.forSave }
      )
    const isDirectory = stats.isDirectory()
    const grant = isDirectory
      ? null
      : this.grants.createTerminalFileGrant({
          worktreeId: args.worktreeId,
          absolutePath: canonicalPath,
          clientId: args.clientId,
          stats,
          contentDigest,
          contentBlocks
        })
    return {
      worktree: args.worktreeId,
      relativePath: null,
      absolutePath: canonicalPath,
      exists: true,
      isDirectory,
      openTarget: grant
        ? {
            kind: 'absolute-file',
            provider: grant.provider,
            absolutePath: canonicalPath,
            grantId: grant.id,
            byteLength: stats.size,
            // Why: a grant serves text only; a binary file opens where its bytes editors page it.
            ...(binary || isMobileBinaryPath(basename(canonicalPath))
              ? { binary: true as const }
              : {})
          }
        : undefined
    }
  }

  async readTerminalArtifactFile(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    clientId?: string,
    forSave?: boolean
  ): Promise<RuntimeFileReadResult> {
    const { grant, target } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    if (isMobileBinaryPath(basename(grant.absolutePath))) {
      throw new Error('binary_file')
    }
    let content: string
    const handle = await openGrantToRead(grant, forSave)
    try {
      content = await readLocalTerminalArtifactFileFromHandle(handle, grant)
    } finally {
      await handle.close()
    }
    this.grants.refreshTerminalFileGrant(grant)
    const truncated = truncateMobileFilePreview(content)

    return {
      worktree: target.worktree.id,
      relativePath: grant.absolutePath,
      content: truncated.content,
      truncated: truncated.truncated,
      byteLength: truncated.byteLength
    }
  }

  async readTerminalArtifactPreview(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    clientId?: string,
    maxContentBytes?: number
  ): Promise<RuntimeFilePreviewResult> {
    const { grant } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    const handle = await openGrantToRead(grant)
    try {
      const preview = await readLocalTerminalArtifactPreviewFromHandle(
        handle,
        grant,
        maxContentBytes
      )
      this.grants.refreshTerminalFileGrant(grant)
      return assertPreviewWithinTransportBudget(preview, maxContentBytes)
    } finally {
      await handle.close()
    }
  }

  async readTerminalArtifactChunk(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    offset: number,
    length: number,
    clientId?: string
  ): Promise<RuntimeFileReadChunkResult> {
    const { grant } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    const handle = await openGrantToRead(grant)
    try {
      const chunk = await readLocalTerminalArtifactRangeFromHandle(handle, grant, offset, length)
      this.grants.refreshTerminalFileGrant(grant)
      return chunk
    } finally {
      await handle.close()
    }
  }

  /** A granted file's `files.stat` answer, so a reader can page it and spot a rewrite. */
  async statTerminalArtifact(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    clientId?: string
  ): Promise<{ size: number; isDirectory: false; mtime: number; ctime: number }> {
    const { grant } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    const handle = await openGrantToRead(grant)
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) {
        throw new Error('Cannot read a directory')
      }
      assertTerminalFileGrantFresh(grant, stats)
      this.grants.refreshTerminalFileGrant(grant)
      return { size: stats.size, isDirectory: false, mtime: stats.mtimeMs, ctime: stats.ctimeMs }
    } finally {
      await handle.close()
    }
  }

  revokeTerminalFileGrantsForClient(clientId: string): void {
    this.grants.revokeTerminalFileGrantsForClient(clientId)
  }

  writeTerminalArtifactFile(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    content: string,
    clientId?: string
  ): Promise<{ ok: true }> {
    return writeTerminalArtifactFile(
      this.grants,
      worktreeSelector,
      grantId,
      absolutePath,
      content,
      clientId
    )
  }
}
