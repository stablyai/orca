// Extract pinned members in-process without requiring unzip; reject unexpected entries or sizes.

import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { ZipCentralEntry } from '#shared/archives/zip-central-directory'
import {
  readZipCentralDirectoryFromFile,
  streamZipEntryToFile
} from '#shared/archives/zip-file-stream'
import { errorMessage } from '#shared/errors/error-message'

const MAX_PINNED_CENTRAL_DIR_BYTES = 16 * 1024 * 1024

export async function extractPinnedZipMembers(
  archivePath: string,
  directory: string,
  members: readonly { path: string; bytes: number }[],
  label: string,
  signal: AbortSignal
): Promise<void> {
  const expected = new Map(members.map((member) => [member.path, member.bytes]))
  const archiveHandle = await open(archivePath, 'r')
  try {
    const { size: fileSize } = await archiveHandle.stat()
    // Allow reading one extra entry beyond expected so unexpected entries report a specific name.
    let entries: ZipCentralEntry[]
    try {
      entries = await readZipCentralDirectoryFromFile(
        archiveHandle,
        fileSize,
        Math.max(1, expected.size + 1),
        MAX_PINNED_CENTRAL_DIR_BYTES,
        signal
      )
    } catch (error) {
      if (error instanceof Error && error.message.includes('maximum entry count')) {
        throw new Error(`The ${label} archive has unexpected entries.`)
      }
      throw error
    }
    const seen = new Set<string>()
    const matched: { entry: ZipCentralEntry; bytes: number }[] = []
    for (const entry of entries) {
      const bytes = expected.get(entry.name)
      if (bytes === undefined || seen.has(entry.name)) {
        throw new Error(
          `The ${label} archive has an unexpected entry ${JSON.stringify(entry.name)}.`
        )
      }
      if (entry.uncompressedSize > bytes) {
        throw new Error(`The ${label} archive has a ${entry.name} larger than expected.`)
      }
      seen.add(entry.name)
      matched.push({ entry, bytes })
    }
    if (seen.size !== expected.size) {
      throw new Error(`The ${label} archive is missing a file or has one cut short.`)
    }

    for (const { entry, bytes } of matched) {
      signal.throwIfAborted()
      const outHandle = await open(join(directory, entry.name), 'wx', 0o700)
      try {
        const written = await streamZipEntryToFile(archiveHandle, entry, outHandle, bytes, signal)
        if (written !== bytes) {
          throw new Error(`The ${label} archive is missing a file or has one cut short.`)
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'larger than expected') {
          throw new Error(`The ${label} archive has a ${entry.name} larger than expected.`)
        }
        if (error instanceof Error && error.message.startsWith('The ')) {
          throw error
        }
        if (signal.aborted) {
          throw error
        }
        throw new Error(
          `The ${label} archive has an unreadable ${entry.name}: ${errorMessage(error)}.`
        )
      } finally {
        await outHandle.close()
      }
    }
  } finally {
    await archiveHandle.close()
  }
}
