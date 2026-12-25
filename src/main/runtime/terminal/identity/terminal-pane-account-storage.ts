import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { TerminalPaneAccountRecord } from './terminal-pane-account-registry'

export async function readOptional(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf-8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return ''
    }
    throw error
  }
}

// Bound each turn of the main loop while the serialized writer checkpoints live rows.
async function* checkpoint(
  panes: ReadonlyMap<string, TerminalPaneAccountRecord>,
  next: string
): AsyncGenerator<string> {
  let chunk = `{"version":1,"generation":"${next}","panes":{`
  let count = 0
  for (const [id, record] of panes) {
    if (count) {
      chunk += ','
    }
    chunk += `${JSON.stringify(id)}:${JSON.stringify(record)}`
    if (++count % 100 === 0) {
      yield chunk
      chunk = ''
    }
  }
  yield `${chunk}}}\n`
}

export async function writePaneAccountSnapshot(
  path: string,
  panes: ReadonlyMap<string, TerminalPaneAccountRecord>,
  next: string
): Promise<void> {
  const tmp = `${path}.${next}.tmp`
  try {
    await writeFile(tmp, checkpoint(panes, next), { mode: 0o600 })
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

export async function appendBatch(
  path: string,
  generation: string,
  changes: [string, TerminalPaneAccountRecord | null][]
): Promise<void> {
  // Prefix the separator so a torn tail cannot swallow the next committed batch.
  const data = `\n${JSON.stringify([generation, changes])}`
  try {
    await appendFile(path, data, { mode: 0o600 })
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, data, { mode: 0o600 })
  }
}
