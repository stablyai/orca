import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readTrackedSourcesMatching,
  runStrictCheck
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { stripCommentsAndLiteralText } from '../../ratchet-baseline/strip-comments.mjs'

// memo() blocks the parent re-render a language switch relies on, so a memoized component in a
// translating file must subscribe itself or its labels stay in the previous language.

const SCAN_ROOT = 'src/renderer/src'

const TRANSLATE_CALL = /\btranslate\(/
const SUBSCRIPTION_CALL = /\b(?:useUiLanguageRevision|useTranslation|useTranslate|useIntlLocale)\(/
const MEMO_CALL = /\b(?:React\.)?memo\(\s*(?:function\s+([\w$]+)|([\w$]+)\s*[,)])/g
const TOP_LEVEL_BOUNDARY = /^[^\s)}\]]/gm

function topLevelBlockFrom(sourceText, start, boundaries) {
  const end = boundaries.find((index) => index > start) ?? sourceText.length
  return sourceText.slice(start, end)
}

function declarationStart(sourceText, name) {
  const declaration = new RegExp(
    `^(?:export\\s+)?(?:default\\s+)?(?:function\\s+${name}\\b|(?:const|let)\\s+${name}\\s*[:=])`,
    'm'
  )
  return declaration.exec(sourceText)?.index ?? null
}

export function isScannedPath(rel) {
  return rel.startsWith(`${SCAN_ROOT}/`) && rel.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(rel)
}

/** Memoized in-file components lacking a language subscription, when the file translates. */
export function findUnsubscribedMemoComponents(sourceText, file) {
  const code = stripCommentsAndLiteralText(sourceText, file)
  if (!TRANSLATE_CALL.test(code)) {
    return []
  }
  const boundaries = [...code.matchAll(TOP_LEVEL_BOUNDARY)].map((match) => match.index)
  const unsubscribed = []
  for (const match of code.matchAll(MEMO_CALL)) {
    const inlineName = match[1]
    const name = inlineName ?? match[2]
    const start = inlineName ? match.index : declarationStart(code, name)
    // Memoized imports are checked in the file that declares them.
    if (start === null) {
      continue
    }
    const body = topLevelBlockFrom(code, start, boundaries)
    if (!SUBSCRIPTION_CALL.test(body)) {
      unsubscribed.push(name)
    }
  }
  return [...new Set(unsubscribed)]
}

export function collectUnsubscribedMemoComponents(root = process.cwd()) {
  const entries = []
  const sources = readTrackedSourcesMatching(root, [SCAN_ROOT], ['memo('], isScannedPath)
  for (const [rel, source] of sources) {
    for (const name of findUnsubscribedMemoComponents(source, rel)) {
      entries.push(`${rel}#${name}`)
    }
  }
  return entries.sort()
}

export function main(root = process.cwd()) {
  return runStrictCheck({
    name: 'memo-translate-subscription',
    violations: collectUnsubscribedMemoComponents(root).map(
      (entry) => `${entry}: memoized in a translating file, but not subscribed to language changes`
    ),
    fix: [
      'Call useUiLanguageRevision() from @/i18n/use-ui-language-revision in the memoized',
      'component (and add its value to useMemo deps that build translated values).'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
