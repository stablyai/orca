import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'

import { getTypeScript } from '../../tool-invocation/typescript-api.mjs'
import { isTestOnlySourcePath } from '../../static-analysis/process-boundaries/test-only-source-path.mjs'
import { collectCachedCandidates } from './cached-localization-candidates.mjs'
import { isVisibleObjectKey } from './localization-visible-object-keys.mjs'
import {
  expressionNameText,
  findAncestor,
  hasAncestorObjectPropertyName,
  isCopyPreservingBinaryOperator,
  isDeferredScopeBoundary,
  isInsideConditionalConditionOrElementKey,
  isSearchKeywordTupleText,
  nearestAncestorObjectPropertyName,
  nearestObjectPropertyName,
  propertyNameText
} from './localization-ast-queries.mjs'
import {
  catalogDataKind,
  isErrorMessage,
  readCatalogEnglish
} from './localization-coded-copy-rules.mjs'

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts'])
const SKIP_PATH_PARTS = new Set(['.git', 'dist', 'node_modules', 'out', '__snapshots__', 'assets'])
const LOCALIZATION_CALL_NAMES = new Set(['t', 'translate', 'translateMain'])
const CLASS_PROPERTY_NAMES = new Set(['className', 'classNames'])
// Why: the children of these elements are CSS or code, never copy a translator should see.
const NON_COPY_JSX_ELEMENTS = new Set(['style', 'script'])
const USER_VISIBLE_JSX_ATTRIBUTES = new Set([
  // React Native screen-reader copy (mobile/).
  'accessibilityHint',
  'accessibilityLabel',
  'ariaLabel',
  'aria-label',
  'aria-description',
  'alt',
  'description',
  'emptyText',
  'headerTitle',
  'helperText',
  'keywords',
  'label',
  'message',
  'placeholder',
  'subtitle',
  'text',
  'title',
  'toggleDescription',
  'tooltip'
])
const USER_VISIBLE_FUNCTION_NAMES = new Set([
  'alert',
  'confirm',
  'prompt',
  'searchKeywords',
  'showError',
  'showToast',
  'toast'
])
const USER_VISIBLE_OBJECT_METHODS = new Set([
  'error',
  'info',
  'loading',
  'message',
  'promise',
  'success',
  'warning'
])
const USER_VISIBLE_OBJECT_NAMES = new Set(['toast'])
// Shared copy the desktop draws besides the renderer; its agent- and CLI-facing files are
// allowlisted by path.
const DEFAULT_SOURCE_ROOTS = [
  path.join('src', 'renderer', 'src'),
  path.join('src', 'shared', 'bots'),
  path.join('src', 'shared', 'composio')
]

function normalizePath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/')
}

export function isSkippedFile(root, filePath) {
  const relative = normalizePath(root, filePath)
  if (
    relative.endsWith('.d.ts') ||
    relative.includes('.generated.') ||
    isTestOnlySourcePath(relative)
  ) {
    return true
  }
  return relative.split('/').some((part) => SKIP_PATH_PARTS.has(part))
}

async function collectSourceFiles(root, dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_PATH_PARTS.has(entry.name)) {
        files.push(...(await collectSourceFiles(root, fullPath)))
      }
      continue
    }
    if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !isSkippedFile(root, fullPath)
    ) {
      files.push(fullPath)
    }
  }

  return files
}

function hasHumanLanguageText(text) {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length < 2) {
    return false
  }
  if (/^[\d\s!-/:-@[-`{-~]+$/.test(trimmed)) {
    return false
  }
  return /[A-Za-z\u00C0-\u024F\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(trimmed)
}

function compactText(text) {
  return text.replace(/\s+/g, ' ').trim()
}

function lineAndColumn(sourceFile, node) {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
  return { line: position.line + 1, column: position.character + 1 }
}

function stringParts(ts, node) {
  if (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [{ text: node.text, dynamic: false }]
  }
  if (!ts.isTemplateExpression(node)) {
    return []
  }
  return [
    { text: node.head.text, dynamic: true },
    ...node.templateSpans.map((span) => ({ text: span.literal.text, dynamic: true }))
  ]
}

function isInsideLocalizationCall(ts, node) {
  let current = node.parent
  while (current) {
    if (ts.isCallExpression(current)) {
      const name = expressionNameText(current.expression)
      if (name && LOCALIZATION_CALL_NAMES.has(name.split('.').at(-1) ?? name)) {
        return true
      }
    }
    current = current.parent
  }
  return false
}

function isJsxAttributeValue(ts, node) {
  const parent = node.parent
  if (!parent) {
    return undefined
  }
  if (ts.isJsxAttribute(parent)) {
    return propertyNameText(parent.name)
  }
  if (parent && ts.isJsxExpression(parent) && parent.parent && ts.isJsxAttribute(parent.parent)) {
    return propertyNameText(parent.parent.name)
  }
  return undefined
}

function ancestorJsxAttributeName(ts, node) {
  let child = node
  let current = node.parent
  while (current) {
    if (ts.isJsxAttribute(current)) {
      return propertyNameText(current.name)
    }
    if (
      ts.isJsxExpression(current) ||
      ts.isConditionalExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isBinaryExpression(current) ||
      ts.isArrayLiteralExpression(current) ||
      ts.isSpreadElement(current) ||
      ((ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) &&
        current.expression === child)
    ) {
      child = current
      current = current.parent
      continue
    }
    return undefined
  }
  return undefined
}

function isRenderedJsxExpression(ts, node) {
  let current = node.parent
  while (current) {
    if (ts.isJsxExpression(current)) {
      return (
        ts.isJsxElement(current.parent) ||
        ts.isJsxFragment(current.parent) ||
        ts.isJsxSelfClosingElement(current.parent)
      )
    }
    if (
      ts.isConditionalExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isTemplateExpression(current) ||
      ts.isNoSubstitutionTemplateLiteral(current)
    ) {
      if (ts.isConditionalExpression(current) && current.condition === node) {
        return false
      }
      current = current.parent
      continue
    }
    if (ts.isBinaryExpression(current)) {
      if (!isCopyPreservingBinaryOperator(current.operatorToken.kind)) {
        return false
      }
      current = current.parent
      continue
    }
    return false
  }
  return false
}

function isVisibleCallExpression(call) {
  const expressionName = expressionNameText(call.expression)
  if (!expressionName) {
    return false
  }
  const parts = expressionName.split('.')
  const methodName = parts.at(-1)
  const objectName = parts.at(-2)
  return (
    USER_VISIBLE_FUNCTION_NAMES.has(expressionName) ||
    USER_VISIBLE_FUNCTION_NAMES.has(methodName ?? '') ||
    (objectName !== undefined &&
      USER_VISIBLE_OBJECT_NAMES.has(objectName) &&
      USER_VISIBLE_OBJECT_METHODS.has(methodName ?? ''))
  )
}

function isUserVisibleCallArgument(ts, node, includeNativeDialogFields = false) {
  const call = findAncestor(node, ts.isCallExpression)
  if (!call || !isVisibleCallExpression(call)) {
    return false
  }
  const callPropertyName = nearestAncestorObjectPropertyName(node, call)
  return !callPropertyName || isVisibleObjectKey(callPropertyName, includeNativeDialogFields)
}

function isInsideNonCopyJsxElement(ts, node) {
  const element = findAncestor(node, (ancestor) => ts.isJsxElement(ancestor))
  return Boolean(element && NON_COPY_JSX_ELEMENTS.has(element.openingElement.tagName.getText()))
}

function classifyStringNode(ts, node, includeNativeDialogFields = false) {
  if (
    hasAncestorObjectPropertyName(node, CLASS_PROPERTY_NAMES) ||
    isInsideNonCopyJsxElement(ts, node) ||
    isInsideConditionalConditionOrElementKey(node, isVisibleCallExpression)
  ) {
    return undefined
  }

  if (
    findAncestor(
      node,
      (ancestor) =>
        ts.isBinaryExpression(ancestor) &&
        !isCopyPreservingBinaryOperator(ancestor.operatorToken.kind),
      isDeferredScopeBoundary
    )
  ) {
    return undefined
  }

  const jsxAttributeName = isJsxAttributeValue(ts, node)
  if (jsxAttributeName) {
    return USER_VISIBLE_JSX_ATTRIBUTES.has(jsxAttributeName)
      ? `jsx-attribute:${jsxAttributeName}`
      : undefined
  }

  const ancestorAttributeName = ancestorJsxAttributeName(ts, node)
  if (ancestorAttributeName) {
    return USER_VISIBLE_JSX_ATTRIBUTES.has(ancestorAttributeName)
      ? `jsx-attribute:${ancestorAttributeName}`
      : undefined
  }

  if (ts.isJsxText(node)) {
    return 'jsx-text'
  }

  const objectPropertyName = nearestObjectPropertyName(node)
  if (objectPropertyName && !isVisibleObjectKey(objectPropertyName, includeNativeDialogFields)) {
    return undefined
  }

  if (isUserVisibleCallArgument(ts, node, includeNativeDialogFields)) {
    return 'user-visible-call'
  }

  const ancestorObjectPropertyName = nearestAncestorObjectPropertyName(node)
  if (
    ancestorObjectPropertyName &&
    !isVisibleObjectKey(ancestorObjectPropertyName, includeNativeDialogFields)
  ) {
    return undefined
  }

  if (isRenderedJsxExpression(ts, node)) {
    return 'jsx-expression'
  }

  if (objectPropertyName) {
    return `object-property:${objectPropertyName}`
  }

  return undefined
}

function areaForFile(relativePath) {
  const rendererPrefix = 'src/renderer/src/'
  if (!relativePath.startsWith(rendererPrefix)) {
    return relativePath.split('/').slice(0, 2).join('/')
  }

  const withoutPrefix = relativePath.slice(rendererPrefix.length)
  const parts = withoutPrefix.split('/')
  if (parts[0] === 'components' && parts[1]) {
    return `renderer/${parts[1]}`
  }
  return `renderer/${parts[0] ?? 'root'}`
}

export function collectLocalizationCandidates(
  filePath,
  sourceText,
  root = process.cwd(),
  options = {}
) {
  const ts = getTypeScript()
  const sourceKind =
    filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    sourceKind
  )
  const reports = []
  const relativePath = normalizePath(root, filePath)

  function pushReport(node, kind, text, dynamic = false) {
    const value = compactText(text)
    if (
      !hasHumanLanguageText(value) ||
      isInsideLocalizationCall(ts, node) ||
      isSearchKeywordTupleText(node)
    ) {
      return
    }
    const position = lineAndColumn(sourceFile, node)
    reports.push({
      area: areaForFile(relativePath),
      filePath: relativePath,
      start: node.getStart(sourceFile),
      end: node.getEnd(),
      line: position.line,
      column: position.column,
      kind,
      text: value,
      dynamic
    })
  }

  function visit(node) {
    if (ts.isExpressionWithTypeArguments(node)) {
      visit(node.expression)
      return
    }

    if (ts.isTypeNode(node)) {
      return
    }

    if (ts.isJsxText(node)) {
      pushReport(node, 'jsx-text', node.text)
      return
    }

    // A quoted key ('line': …) names the property; only its value can be copy.
    if (node.parent && ts.isPropertyAssignment(node.parent) && node.parent.name === node) {
      return
    }

    if (
      ts.isStringLiteralLike(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const kind =
        catalogDataKind(relativePath, node) ??
        classifyStringNode(ts, node, options.includeNativeDialogFields) ??
        (isErrorMessage(relativePath, node) &&
        stringParts(ts, node).some(({ text }) => / \S/.test(text))
          ? 'error-message'
          : undefined)
      if (kind) {
        for (const part of stringParts(ts, node)) {
          pushReport(node, kind, part.text, part.dynamic)
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return reports
}

function groupByArea(reports) {
  const groups = new Map()
  for (const report of reports) {
    const group = groups.get(report.area) ?? { area: report.area, count: 0, files: new Map() }
    group.count += 1
    group.files.set(report.filePath, (group.files.get(report.filePath) ?? 0) + 1)
    groups.set(report.area, group)
  }
  return [...groups.values()].sort((left, right) => right.count - left.count)
}

function formatReports(_root, reports) {
  return reports
    .map(
      (report) =>
        `${report.filePath}:${report.line}:${report.column} ${report.kind}: ${JSON.stringify(report.text)}`
    )
    .join('\n')
}

function formatMarkdownReport(reports) {
  const groups = groupByArea(reports)
  const lines = [
    '# Localization Candidate Inventory',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    `Total candidates: ${reports.length}`,
    '',
    '## Area Summary',
    ''
  ]

  for (const group of groups) {
    lines.push(`- ${group.area}: ${group.count} candidates across ${group.files.size} files`)
  }

  lines.push('', '## Candidates', '')
  for (const group of groups) {
    lines.push(`### ${group.area}`, '')
    for (const report of reports.filter((entry) => entry.area === group.area)) {
      lines.push(
        `- \`${report.filePath}:${report.line}:${report.column}\` ${report.kind}: ${JSON.stringify(report.text)}`
      )
    }
    lines.push('')
  }

  return lines.join('\n')
}

function parseArgs(argv) {
  const options = {
    allowlistPath: path.join('config', 'localization-coverage-allowlist.json'),
    check: false,
    format: 'summary',
    includeNativeDialogFields: false,
    outputPath: null,
    sourceRoots: []
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') {
      options.format = 'json'
    } else if (arg === '--markdown') {
      options.format = 'markdown'
    } else if (arg === '--native-dialog-fields') {
      options.includeNativeDialogFields = true
    } else if (arg === '--check') {
      options.check = true
    } else if (arg === '--allowlist') {
      options.allowlistPath = argv[index + 1] ?? options.allowlistPath
      index += 1
    } else if (arg === '--output') {
      options.outputPath = argv[index + 1] ?? null
      index += 1
    } else if (arg === '--source-root') {
      // Repeatable: mobile spans app/, src/ and web-entry/ under one allowlist.
      if (argv[index + 1]) {
        options.sourceRoots.push(argv[index + 1])
      }
      index += 1
    }
  }
  if (options.sourceRoots.length === 0) {
    options.sourceRoots.push(...DEFAULT_SOURCE_ROOTS)
  }

  return options
}

function candidateSignature(candidate) {
  return JSON.stringify({
    filePath: candidate.filePath,
    kind: candidate.kind,
    text: candidate.text,
    dynamic: candidate.dynamic
  })
}

function kindSignature(candidate) {
  return JSON.stringify({
    filePath: candidate.filePath,
    kind: candidate.kind
  })
}

async function readAllowlist(root, allowlistPath) {
  const absolutePath = path.resolve(root, allowlistPath)
  const raw = await fs.readFile(absolutePath, 'utf8')
  return JSON.parse(raw)
}

/**
 * Supports whole-file entries (no `kind`), exact-text entries (`kind` + `text`), and
 * file+kind count-capped entries (`kind` without `text`) for staged legacy ratchets.
 */
export function findNewCandidates(reports, allowlist) {
  const allowedFiles = new Set()
  const remainingExactCounts = new Map()
  const remainingKindCounts = new Map()

  for (const entry of allowlist) {
    if (entry.kind === undefined) {
      allowedFiles.add(entry.filePath)
      continue
    }
    if (entry.text === undefined) {
      const signature = kindSignature(entry)
      remainingKindCounts.set(
        signature,
        (remainingKindCounts.get(signature) ?? 0) + (entry.count ?? 0)
      )
      continue
    }
    const signature = candidateSignature(entry)
    remainingExactCounts.set(
      signature,
      (remainingExactCounts.get(signature) ?? 0) + (entry.count ?? 0)
    )
  }

  const newCandidates = []
  for (const report of reports) {
    if (allowedFiles.has(report.filePath)) {
      continue
    }
    const exactSignature = candidateSignature(report)
    const exactRemaining = remainingExactCounts.get(exactSignature) ?? 0
    if (exactRemaining > 0) {
      remainingExactCounts.set(exactSignature, exactRemaining - 1)
      continue
    }
    const reportKindSignature = kindSignature(report)
    const kindRemaining = remainingKindCounts.get(reportKindSignature) ?? 0
    if (kindRemaining > 0) {
      remainingKindCounts.set(reportKindSignature, kindRemaining - 1)
      continue
    }
    newCandidates.push(report)
  }

  return newCandidates
}

export async function main(root = process.cwd(), argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  const files = []
  for (const sourceRoot of options.sourceRoots) {
    files.push(...(await collectSourceFiles(root, path.resolve(root, sourceRoot))))
  }
  const catalogEnglish = await readCatalogEnglish(root)
  const candidates = await collectCachedCandidates(root, files, {
    auditModule: import.meta.filename,
    options,
    collect: (filePath, sourceText) =>
      collectLocalizationCandidates(filePath, sourceText, root, options)
  })
  // Filtered here, not while collecting, so an en.json edit keeps the cache.
  const reports = candidates.filter(
    ({ kind, text }) => !(kind.startsWith('catalog-data:') && catalogEnglish?.has(text))
  )

  if (options.check) {
    const allowlist = await readAllowlist(root, options.allowlistPath)
    const newCandidates = findNewCandidates(reports, allowlist)
    if (newCandidates.length > 0) {
      console.error('New unlocalized UI strings were found.')
      console.error('Localize them or add a reviewed exclusion to the localization allowlist.')
      console.error('')
      console.error(formatReports(root, newCandidates))
      return 1
    }
    console.log(`Localization coverage check passed with ${reports.length} allowlisted candidates.`)
    return 0
  }

  const output =
    options.format === 'json'
      ? `${JSON.stringify(reports, null, 2)}\n`
      : options.format === 'markdown'
        ? `${formatMarkdownReport(reports)}\n`
        : `${reports.length} localization candidates in ${files.length} files.\n${groupByArea(
            reports
          )
            .map((group) => `${group.area}: ${group.count}`)
            .join('\n')}\n`

  if (options.outputPath) {
    await fs.mkdir(path.dirname(path.resolve(root, options.outputPath)), { recursive: true })
    await fs.writeFile(path.resolve(root, options.outputPath), output)
  } else {
    process.stdout.write(output)
  }

  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main())
}
