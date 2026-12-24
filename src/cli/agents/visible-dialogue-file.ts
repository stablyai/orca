import { createHash } from 'node:crypto'
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isRedactedDialogueText } from '../../shared/agent-conversations/visible-dialogue-redaction'
import { requirePrivateDialogueOutput } from './private-dialogue-output'

export type VisibleDialogueSnapshot = {
  schema?: string
  rows?: unknown
  origin?: {
    method?: string
    coverage?: string
    historical_deletions?: string
    non_visible_journal_integrity?: string
  }
  manifest: {
    complete: boolean
    source_count: number
    visible_count: number
    visible_sha256: string
    captured_at: string
    source_sha256: string
  }
}

async function requireSameOutput(path: string, identity: BigIntStats) {
  const named = await lstat(path, { bigint: true })
  if (
    !named.isFile() ||
    identity.ino === 0n ||
    named.dev !== identity.dev ||
    named.ino !== identity.ino ||
    named.birthtimeNs !== identity.birthtimeNs
  ) {
    throw new Error('Dialogue output identity changed during creation.')
  }
}

export async function writeVisibleDialogueFiles(output: string, snapshot: VisibleDialogueSnapshot) {
  if (
    snapshot.schema !== 'orca-visible-dialogue/v2' ||
    snapshot.origin?.method !== 'orca-pi-linear-history/v1' ||
    snapshot.origin.coverage !== 'present-linear-visible' ||
    snapshot.origin.historical_deletions !== 'unknown' ||
    snapshot.origin.non_visible_journal_integrity !== 'not_verified' ||
    snapshot.manifest?.complete !== true
  ) {
    throw new Error('Host did not return a complete, native-verified dialogue snapshot.')
  }
  if (
    !Array.isArray(snapshot.rows) ||
    snapshot.rows.length !== snapshot.manifest.source_count ||
    snapshot.rows.some((row: unknown) => {
      if (!Array.isArray(row) || row.length !== 7) {
        return true
      }
      const role: unknown = row[3]
      const text: unknown = row[4]
      return role === null
        ? text !== null
        : (role !== 'user' && role !== 'assistant') ||
            typeof text !== 'string' ||
            !isRedactedDialogueText(text)
    })
  ) {
    throw new Error('Dialogue output refused: visible text is not at the redaction fixed point.')
  }
  const bytes = Buffer.from(`${JSON.stringify(snapshot)}\n`, 'utf8')
  const file_sha256 = createHash('sha256').update(bytes).digest('hex')
  const { source_count, visible_count, visible_sha256, source_sha256, captured_at } =
    snapshot.manifest
  const receipt = {
    schema: 'orca-visible-dialogue-file/v1',
    file_sha256,
    source_sha256,
    visible_sha256,
    captured_at,
    coverage: snapshot.origin.coverage,
    historical_deletions: snapshot.origin.historical_deletions,
    non_visible_journal_integrity: snapshot.origin.non_visible_journal_integrity
  }
  const path = resolve(output)
  await requirePrivateDialogueOutput(dirname(path), true)
  const owned: { path: string; file: FileHandle; identity?: BigIntStats }[] = []
  const reserve = async (name: string) => {
    const file = await open(name, 'wx', 0o600)
    const item: (typeof owned)[number] = { path: name, file }
    owned.push(item)
    item.identity = await file.stat({ bigint: true })
    await requirePrivateDialogueOutput(name, false)
    await requireSameOutput(name, item.identity)
    return file
  }
  let succeeded = false
  try {
    const snapshotFile = await reserve(path)
    const receiptFile = await reserve(`${path}.receipt.json`)
    await receiptFile.writeFile(`${JSON.stringify(receipt)}\n`)
    await receiptFile.sync()
    await snapshotFile.writeFile(bytes)
    await snapshotFile.sync()
    succeeded = true
  } finally {
    await Promise.allSettled(owned.map(({ file }) => file.close()))
    if (!succeeded) {
      for (const item of owned.toReversed()) {
        if (item.identity) {
          await requireSameOutput(item.path, item.identity)
            .then(() => unlink(item.path))
            .catch(() => undefined)
        }
      }
    }
  }
  return { source_count, visible_count, visible_sha256, file_sha256 }
}
