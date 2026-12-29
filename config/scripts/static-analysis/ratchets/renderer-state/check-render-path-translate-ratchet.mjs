import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { countPerFileCached } from '../../clone-result-cache/cached-file-counts.mjs'
import {
  describeCounts,
  runStrictCheck,
  trackedSourceEntries
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import {
  I18N_FUNCTIONS,
  SCAN_ROOT,
  collectI18nCalls,
  isRenderPathCall,
  isScannedRendererPath,
  parseSource
} from '../../../localization/reactive-translate/render-path-translate.mjs'

// translate()/getIntlLocale() read the language from module state, so a memoized render keeps
// the old language; components and hooks read it from useTranslate()/useIntlLocale() instead.

const I18N_CALL = new RegExp(`\\b(?:${I18N_FUNCTIONS.join('|')})\\b`)

export function countRenderPathTranslateCalls(rel, sourceText) {
  if (!I18N_CALL.test(sourceText)) {
    return 0
  }
  return collectI18nCalls(parseSource(rel, sourceText)).calls.filter(isRenderPathCall).length
}

export function collectRenderPathTranslateCounts(root = process.cwd()) {
  return countPerFileCached(
    root,
    {
      name: 'render-path-translate-counts',
      entry: import.meta.filename,
      packages: ['typescript-api']
    },
    trackedSourceEntries(root, [SCAN_ROOT], isScannedRendererPath, I18N_FUNCTIONS),
    (source, rel) => countRenderPathTranslateCalls(rel, source)
  )
}

export function main(root = process.cwd()) {
  return runStrictCheck({
    name: 'render-path-translate',
    violations: describeCounts(
      collectRenderPathTranslateCounts(root),
      'render-path translate()/getIntlLocale() call(s)'
    ),
    fix: [
      'Call `const t = useTranslate()` (or `useIntlLocale()`) at the top of the component or',
      'hook and use it during render; React Compiler memoizes module translate() calls on',
      'their arguments only. Rewrite a file: pnpm i18n:reactive-translate <path>'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
