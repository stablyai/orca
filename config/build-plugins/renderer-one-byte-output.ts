import type { Plugin } from 'vite'

// Matching escape pairs whole keeps an escaped backslash from swallowing the character after it.
const CSS_ESCAPE_OR_WIDE = /\\([^])|[^\0-\xff]/gu

export function escapeWideCssCharacters(css: string): string {
  return css.replace(CSS_ESCAPE_OR_WIDE, (match, escaped: string | undefined) => {
    const codePoint = (escaped ?? match).codePointAt(0)!
    return codePoint > 0xff ? `\\${codePoint.toString(16)} ` : match
  })
}

/** One character above U+00FF makes the browser keep the whole file at two bytes per character. */
export function createRendererOneByteOutputPlugin(): Plugin {
  return {
    name: 'orca-renderer-one-byte-output',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type === 'asset') {
            if (output.fileName.endsWith('.css')) {
              output.source = escapeWideCssCharacters(
                typeof output.source === 'string'
                  ? output.source
                  : Buffer.from(output.source).toString('utf8')
              )
            }
            continue
          }
          // The minifier escapes everything except String.raw text, which only its author can change.
          const wide = output.name.startsWith('startup-') && /[^\0-\xff]/.exec(output.code)
          if (wide) {
            const near = output.code.slice(Math.max(0, wide.index - 60), wide.index + 1)
            this.warn(`Write this character as a \\u escape (${output.fileName}): ${near}`)
          }
        }
      }
    }
  }
}
