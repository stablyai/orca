import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseClaudeCodeOtelJsonl, type ParsedOtelExport } from './otel-parser'

const EMPTY: ParsedOtelExport = { traces: [], costEvents: [] }

/** Reads every *.jsonl OTLP export in a folder, in name order; a missing folder counts as no data. */
export async function readOtelExportDir(dir: string): Promise<ParsedOtelExport> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return EMPTY
    }
    throw error
  }
  const files = names.filter((name) => name.endsWith('.jsonl')).sort()
  if (files.length === 0) {
    return EMPTY
  }
  const texts = await Promise.all(files.map((name) => readFile(path.join(dir, name), 'utf8')))
  return parseClaudeCodeOtelJsonl(texts.join('\n'))
}
