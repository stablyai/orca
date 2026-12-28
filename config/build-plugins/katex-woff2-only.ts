import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const LEGACY_KATEX_ASSET_RE = /(?:^|\/)KaTeX_[^/]+\.(?:woff|ttf)$/
const LEGACY_KATEX_FONT_FALLBACK_RE = /,url\([^)]*KaTeX_[^)]+\.(?:woff|ttf)\)\s*format\([^)]+\)/g

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Drops legacy .woff/.ttf KaTeX font fallbacks; Electron/modern browsers always use .woff2. */
export function createKatexWoff2OnlyPlugin(): Plugin {
  let removedFiles = new Set<string>()
  return {
    name: 'orca-katex-woff2-only',
    enforce: 'post',
    generateBundle(_options, bundle) {
      removedFiles = new Set<string>()
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'asset') {
          continue
        }
        if (LEGACY_KATEX_ASSET_RE.test(fileName)) {
          removedFiles.add(fileName)
          delete bundle[fileName]
          continue
        }
        if (fileName.endsWith('.css') && typeof output.source === 'string') {
          output.source = output.source.replace(LEGACY_KATEX_FONT_FALLBACK_RE, '')
        }
      }
    },
    writeBundle(options) {
      if (removedFiles.size === 0 || !options.dir) {
        return
      }
      const manifestPath = join(options.dir, '.vite', 'manifest.json')
      if (!existsSync(manifestPath)) {
        return
      }
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (!isRecord(parsed)) {
        return
      }
      for (const [key, entry] of Object.entries(parsed)) {
        if (!isRecord(entry)) {
          continue
        }
        if (typeof entry.file === 'string' && removedFiles.has(entry.file)) {
          delete parsed[key]
          continue
        }
        if (Array.isArray(entry.assets)) {
          entry.assets = entry.assets.filter(
            (asset) => typeof asset !== 'string' || !removedFiles.has(asset)
          )
        }
      }
      writeFileSync(manifestPath, JSON.stringify(parsed, null, 2))
    }
  }
}
