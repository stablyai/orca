import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const LOCALE_SOURCE_PATH_RE = /(?:^|[\\/])src[\\/]i18n[\\/]locales[\\/][^\\/]+\.json$/

/** Minifies and gzip-compresses emitted ?url locale JSON catalogs without altering source formatting. */
export function createMinifyLocaleJsonPlugin(): Plugin {
  return {
    name: 'orca-minify-locale-json',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'asset' || !fileName.endsWith('.json')) {
          continue
        }
        const isLocaleAsset = output.originalFileNames.some((orig) =>
          LOCALE_SOURCE_PATH_RE.test(orig)
        )
        if (!isLocaleAsset) {
          continue
        }
        const raw =
          typeof output.source === 'string'
            ? output.source
            : Buffer.from(output.source).toString('utf8')
        const minified = JSON.stringify(JSON.parse(raw))
        output.source = gzipSync(Buffer.from(minified, 'utf8'), { level: 9 })
      }
    }
  }
}
