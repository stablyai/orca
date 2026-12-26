import ts from 'typescript-api'
import { propertyName } from '../module-requests/static-module-specifiers.mjs'
import { describeSourceText } from './event-loop-source-text.mjs'
import { extractUseFacts } from './gated-call-use-collector.mjs'
import { extractDeclarationFacts } from './main-blocking-declarations.mjs'
import { collectSqliteCallSites } from './sqlite-call-use-collector.mjs'

const factsBySources = new WeakMap()

function entryFor(sources, file) {
  let entries = factsBySources.get(sources)
  if (!entries) {
    entries = new Map()
    factsBySources.set(sources, entries)
  }
  let entry = entries.get(file)
  if (!entry) {
    entry = { text: describeSourceText(file, sources.get(file)), parsed: null }
    entries.set(file, entry)
  }
  return entry
}

/** Cheap text facts used to skip files that cannot match; see describeSourceText. */
export function eventLoopSourceText(sources, file) {
  return entryFor(sources, file).text
}

function extractIpcFacts(source) {
  let sendSyncCalls = 0
  let returnValueWrites = 0
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      (ts.isPropertyAccessExpression(node.expression) ||
        ts.isElementAccessExpression(node.expression)) &&
      propertyName(node.expression) === 'sendSync'
    ) {
      sendSyncCalls++
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
      propertyName(node.left) === 'returnValue'
    ) {
      returnValueWrites++
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { sendSyncCalls, returnValueWrites }
}

/**
 * Parses a file once and keeps only what the main-blocking ratchets count. The AST is dropped on return:
 * keeping one per file costs gigabytes.
 */
export function eventLoopSourceFacts(sources, file) {
  const entry = entryFor(sources, file)
  if (!entry.parsed) {
    const contents = sources.get(file)
    const source = ts.createSourceFile(
      file,
      contents,
      { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
      true
    )
    if (source.parseDiagnostics.length > 0) {
      throw new Error(`Cannot parse ${file}; the main-blocking ratchets must not skip it.`)
    }
    const uses = extractUseFacts(source)
    entry.parsed = {
      uses,
      declarations: extractDeclarationFacts(file, source, uses.identifiers),
      sqliteCallSites: entry.text.mayCallSqlite
        ? collectSqliteCallSites(file, contents, source)
        : [],
      ipc: /sendSync|returnValue/.test(entry.text.text)
        ? extractIpcFacts(source)
        : { sendSyncCalls: 0, returnValueWrites: 0 }
    }
  }
  return entry.parsed
}
