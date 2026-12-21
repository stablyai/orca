import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

type Snapshot = {
  schema?: string
  origin?: { method?: string }
  manifest: {
    complete: boolean
    source_count: number
    visible_count: number
    visible_sha256: string
    captured_at: string
    source_sha256: string
  }
}

export async function writeVisibleDialogueFiles(output: string, snapshot: Snapshot) {
  if (
    snapshot.schema !== 'orca-visible-dialogue/v2' ||
    snapshot.origin?.method !== 'orca-pi-linear-history/v1' ||
    snapshot.manifest?.complete !== true
  ) {
    throw new Error('Host did not return a complete, native-verified dialogue snapshot.')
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
    captured_at
  }
  await writeFile(output, bytes, { flag: 'wx', mode: 0o600 })
  await writeFile(`${output}.receipt.json`, `${JSON.stringify(receipt)}\n`, {
    flag: 'wx',
    mode: 0o600
  })
  return { source_count, visible_count, visible_sha256, file_sha256 }
}
