import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'
import {
  describeCounts,
  isProductTypeScriptPath,
  readTrackedSourcesMatching,
  runStrictCheck
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// Clients read a chat card only through the shared readers (nativeChatBotCardOf,
// nativeChatBotMessageCardOf), so a new card can't reach one platform and not the other.

const FIELDS_PATH = 'src/shared/native-chat/bot-cards/native-chat-bot-card-fields.ts'
// The declarations whose properties are the guarded card fields.
const FIELD_TYPES = ['NativeChatBotCardFieldValues', 'NativeChatBotMessageCardFieldValues']
const SCAN_ROOTS = ['src/renderer/src', 'mobile/src']

/** The guarded field names, read from their declaration so a new field is guarded at once. */
export function readCardFields(root = process.cwd()) {
  return parseCardFields(
    path.join(root, FIELDS_PATH),
    readFileSync(path.join(root, FIELDS_PATH), 'utf8')
  )
}

function parseCardFields(file, text) {
  const ts = getTypeScript()
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  const fields = new Set()
  for (const statement of source.statements) {
    if (
      ts.isTypeAliasDeclaration(statement) &&
      FIELD_TYPES.includes(statement.name.text) &&
      ts.isTypeLiteralNode(statement.type)
    ) {
      for (const member of statement.type.members) {
        if (member.name && ts.isIdentifier(member.name)) {
          fields.add(member.name.text)
        }
      }
    }
  }
  if (fields.size === 0) {
    throw new Error(`No card fields found in ${FIELDS_PATH} (${FIELD_TYPES.join(', ')}).`)
  }
  return fields
}

function isScannedPath(rel) {
  return SCAN_ROOTS.some((root) => rel.startsWith(`${root}/`)) && isProductTypeScriptPath(rel)
}

// `window.api.googleSetup` is the preload bridge, not a card.
function isPreloadBridge(ts, expression) {
  return ts.isIdentifier(expression)
    ? expression.text === 'api'
    : ts.isPropertyAccessExpression(expression) && expression.name.text === 'api'
}

function stringLiteralText(ts, node) {
  return ts.isStringLiteralLike(node) ? node.text : null
}

// A property name as written: `f`, `'f'` or a literal computed `['f']`.
function propertyKey(ts, name) {
  if (!name) {
    return null
  }
  if (ts.isComputedPropertyName(name)) {
    return stringLiteralText(ts, name.expression)
  }
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : null
}

function bindingKey(ts, element) {
  return propertyKey(ts, element.propertyName ?? element.name)
}

// An object literal that is the target of `=` or a for-of/for-in head, possibly nested.
function isDestructuringTarget(ts, objectLiteral) {
  let child = objectLiteral
  let parent = objectLiteral.parent
  while (
    parent &&
    (ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === child))
  ) {
    child = parent
    parent = parent.parent
  }
  if (!parent) {
    return false
  }
  if (ts.isBinaryExpression(parent)) {
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === child
  }
  return (
    (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === child
  )
}

function assignmentKey(ts, property) {
  if (
    !ts.isObjectLiteralExpression(property.parent) ||
    !isDestructuringTarget(ts, property.parent)
  ) {
    return null
  }
  if (ts.isShorthandPropertyAssignment(property)) {
    return property.name.text
  }
  return ts.isPropertyAssignment(property) ? propertyKey(ts, property.name) : null
}

/** Reads of a card field: `x.f`, `x?.f`, `x['f']`, `const { f } = x`, `({ f: v } = x)` and `'f' in x`. */
export function countCardFieldReads(fileName, text, fields) {
  const ts = getTypeScript()
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind)
  let count = 0
  const visit = (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      fields.has(node.name.text) &&
      !isPreloadBridge(ts, node.expression)
    ) {
      count += 1
    } else if (
      ts.isElementAccessExpression(node) &&
      fields.has(stringLiteralText(ts, node.argumentExpression))
    ) {
      count += 1
    } else if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      fields.has(bindingKey(ts, node))
    ) {
      count += 1
    } else if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      fields.has(assignmentKey(ts, node))
    ) {
      count += 1
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      fields.has(stringLiteralText(ts, node.left))
    ) {
      count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return count
}

export function collectBotCardFieldReads(root = process.cwd()) {
  const cache = openCloneResultCache(root, {
    name: 'bot-card-field-reader-v1',
    disableVariable: 'ORCA_FILE_COUNTS_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 60_000
  })
  const fieldsFile = path.join(root, FIELDS_PATH)
  const fieldsText = readFileSync(fieldsFile, 'utf8')
  const fieldsKey = hash('sha256', `fields\0${fieldsText}`, 'base64url')
  let fieldList = cache.get(fieldsKey)
  if (!fieldList) {
    fieldList = [...parseCardFields(fieldsFile, fieldsText)].sort()
    cache.set(fieldsKey, fieldList)
  }
  const fields = new Set(fieldList)
  const rule = fieldList.join(',')
  const sources = readTrackedSourcesMatching(root, SCAN_ROOTS, fieldList, isScannedPath)
  const counts = new Map()
  for (const [rel, source] of sources) {
    const key = hash('sha256', `count\0${rule}\0${rel}\0${source}`, 'base64url')
    let count = cache.get(key)
    if (count === undefined) {
      count = countCardFieldReads(rel, source, fields)
      cache.set(key, count)
    }
    if (count > 0) {
      counts.set(rel, count)
    }
  }
  cache.save()
  return counts
}

export function main(root = process.cwd()) {
  return runStrictCheck({
    name: 'bot-card-field-reader',
    violations: describeCounts(collectBotCardFieldReads(root), 'direct card field read(s)'),
    fix: [
      'Read the card with nativeChatBotCardOf or nativeChatBotMessageCardOf (src/shared/native-chat/bot-cards/native-chat-bot-card-kind.ts).'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
