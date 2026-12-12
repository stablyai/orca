import type { Plugin } from 'vite'

const DISABLED_ERROR_MESSAGE =
  '@pierre/diffs Shiki backend is disabled in Orca; use preferredHighlighter: "highlights".'

const SHIKI_BACKEND_STUB_ID = '\0orca-pierre-diffs-shiki-backend-stub'
const SHIKI_LANGS_STUB_ID = '\0orca-pierre-diffs-shiki-langs-stub'
const SHIKI_CORE_STUB_ID = '\0orca-pierre-diffs-shiki-core-stub'
const SHIKI_TEXTMATE_STUB_ID = '\0orca-pierre-diffs-shiki-textmate-stub'
const SHIKI_ONIGURUMA_STUB_ID = '\0orca-pierre-diffs-shiki-oniguruma-stub'
const SHIKI_JAVASCRIPT_STUB_ID = '\0orca-pierre-diffs-shiki-javascript-stub'
const SHIKI_EMPTY_STUB_ID = '\0orca-pierre-diffs-shiki-empty-stub'
const PIERRE_THEMING_THEMES_STUB_ID = '\0orca-pierre-diffs-theming-themes-stub'
const PIERRE_HIGHLIGHTS_THEMES_LOADER_STUB_ID = '\0orca-pierre-diffs-highlights-themes-loader-stub'

const WORKER_SHIKI_CHUNK_RE = /^\.\/shiki-[^/]+\.js$/

const STUB_MODULES: Record<string, string> = {
  [SHIKI_BACKEND_STUB_ID]: `export class ShikiHighlighter {
  static async create() {
    throw new Error(${JSON.stringify(DISABLED_ERROR_MESSAGE)})
  }
}
`,
  [SHIKI_LANGS_STUB_ID]: `export const bundledLanguages = {}
`,
  [SHIKI_CORE_STUB_ID]: `function disabled() {
  throw new Error(${JSON.stringify(DISABLED_ERROR_MESSAGE)})
}
export {
  disabled as createCssVariablesTheme,
  disabled as createHighlighterCore,
  disabled as normalizeTheme
}
`,
  [SHIKI_TEXTMATE_STUB_ID]: `export const EncodedTokenMetadata = undefined
export const INITIAL = undefined
`,
  [SHIKI_ONIGURUMA_STUB_ID]: `export function createOnigurumaEngine() {
  throw new Error(${JSON.stringify(DISABLED_ERROR_MESSAGE)})
}
`,
  [SHIKI_JAVASCRIPT_STUB_ID]: `export function createJavaScriptRegexEngine() {
  throw new Error(${JSON.stringify(DISABLED_ERROR_MESSAGE)})
}
`,
  [SHIKI_EMPTY_STUB_ID]: `export default undefined
`,
  [PIERRE_THEMING_THEMES_STUB_ID]: `export const themes = {
  getTheme() {
    return undefined
  }
}
`,
  [PIERRE_HIGHLIGHTS_THEMES_LOADER_STUB_ID]: `export const themes = {}
`
}

function stripQueryAndHash(id: string): string {
  return id.split('?', 1)[0].split('#', 1)[0]
}

// Workaround until @pierre/diffs makes Shiki optional (https://github.com/pierrecomputer/pierre/issues/1253): Orca pins preferredHighlighter: 'highlights', so stub its unused Shiki backend out of renderer/worker bundles.
export function createPierreDiffsShikiStubPlugin(): Plugin {
  return {
    name: 'orca-pierre-diffs-shiki-stub',
    enforce: 'pre',
    resolveId(source, importer) {
      const normalizedImporter = importer?.replaceAll('\\', '/')
      if (!normalizedImporter?.includes('/@pierre/diffs/')) {
        return null
      }

      const bareSource = stripQueryAndHash(source)
      if (
        bareSource === './backends/shiki.js' ||
        (WORKER_SHIKI_CHUNK_RE.test(bareSource) &&
          normalizedImporter.includes('/@pierre/diffs/dist/worker/'))
      ) {
        return SHIKI_BACKEND_STUB_ID
      }

      if (bareSource === 'shiki/langs') {
        return SHIKI_LANGS_STUB_ID
      }
      if (bareSource === 'shiki/core') {
        return SHIKI_CORE_STUB_ID
      }
      if (bareSource === 'shiki/textmate') {
        return SHIKI_TEXTMATE_STUB_ID
      }
      if (bareSource === 'shiki/engine/oniguruma') {
        return SHIKI_ONIGURUMA_STUB_ID
      }
      if (bareSource === 'shiki/engine/javascript') {
        return SHIKI_JAVASCRIPT_STUB_ID
      }
      if (bareSource === '@pierre/theming/themes') {
        return PIERRE_THEMING_THEMES_STUB_ID
      }
      if (bareSource === '@pierre/highlights/themes/loader') {
        return PIERRE_HIGHLIGHTS_THEMES_LOADER_STUB_ID
      }
      if (
        bareSource === 'shiki' ||
        bareSource.startsWith('shiki/') ||
        bareSource.startsWith('@shikijs/')
      ) {
        return SHIKI_EMPTY_STUB_ID
      }

      return null
    },
    load(id) {
      return STUB_MODULES[id] ?? null
    }
  }
}
