import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { ORCAD_PDF_CHARACTER_MAPS_FILENAME } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'

/** Packs pdf.js's character maps and their license: a JSON line of [name, byteLength] pairs, then the bytes. */
export function stageOrcadPdfCharacterMaps(root, outputDir) {
  const sourceDir = join(root, 'node_modules', 'pdfjs-dist', 'cmaps')
  const files = readdirSync(sourceDir)
    .filter((name) => name.endsWith('.bcmap') || name === 'LICENSE')
    .sort()
    .map((name) => ({ name, bytes: readFileSync(join(sourceDir, name)) }))
  const index = JSON.stringify(files.map(({ name, bytes }) => [name, bytes.length]))
  writeFileSync(
    join(outputDir, ORCAD_PDF_CHARACTER_MAPS_FILENAME),
    brotliCompressSync(Buffer.concat([Buffer.from(`${index}\n`), ...files.map((f) => f.bytes)]))
  )
}
