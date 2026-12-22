// Orca's catalogs stay as upstream ships them; Quibo's entries live in the surface's overlayDir.
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import {
  diffLocaleOverlay,
  mergeLocaleOverlay
} from '../../../../src/shared/quibo/locale-overlay.ts'
import { brandName } from '../../../../src/shared/quibo/branding.ts'

function overlayPath(root, surface, fileName) {
  return surface.overlayDir ? path.join(root, surface.overlayDir, fileName) : undefined
}

async function readTextIfPresent(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

async function readIfPresent(file) {
  const text = await readTextIfPresent(file)
  return text === undefined ? undefined : JSON.parse(text)
}

/** Raw text of `basePath` and its overlay, for checks JSON.parse would hide. */
export async function readCatalogTexts(root, surface, basePath) {
  const overlay = overlayPath(root, surface, path.basename(basePath))
  const overlayText = overlay && (await readTextIfPresent(overlay))
  return [await fs.readFile(basePath, 'utf8'), ...(overlayText ? [overlayText] : [])]
}

/** The catalog the app shows: `basePath` with this surface's overlay on top. */
export async function readMergedCatalog(root, surface, basePath) {
  const base = JSON.parse(await fs.readFile(basePath, 'utf8'))
  const overlay = overlayPath(root, surface, path.basename(basePath))
  return overlay ? mergeLocaleOverlay(base, (await readIfPresent(overlay)) ?? {}) : base
}

/** Saves `merged` without touching Orca's file when the surface has an overlay. */
export async function writeMergedCatalog(root, surface, basePath, merged) {
  const base = await readIfPresent(basePath)
  const overlay = base && overlayPath(root, surface, path.basename(basePath))
  const content = overlay ? diffLocaleOverlay(base, merged) : merged
  // Write-then-rename so an interrupted run can't leave a catalog truncated.
  const target = overlay ?? basePath
  const temporary = `${target}.${process.pid}.tmp`
  await fs.writeFile(temporary, `${JSON.stringify(content, null, 2)}\n`, 'utf8')
  await fs.rename(temporary, target)
}

/** A call's inline default as users read it: Orca's files keep its text and translate() brands it. */
export function shownDefault(relativePath, fallback) {
  return fallback && /^src\/(?:main|renderer)\//.test(relativePath) ? brandName(fallback) : fallback
}
