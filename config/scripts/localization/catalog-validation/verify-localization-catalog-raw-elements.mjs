/**
 * Single-pass AST guard that rejects translation calls inside intrinsic HTML
 * raw-text elements (`<style>`, `<script>`) and `dangerouslySetInnerHTML`
 * attributes on any intrinsic HTML element.
 *
 * Caught:
 * - Direct calls to `LOCALIZATION_FUNCTION_NAMES` (`t`, `translate`,
 *   `translateMain`, `translateSearchKeyword`), file-local named import or
 *   translation-hook aliases (`useTranslate`, `useTranslation`,
 *   `useMobileTranslation`), and member calls `*.t(...)` (including optional
 *   chaining such as `i18n?.t(...)` / `t?.(...)` and dynamic key expressions)
 *   anywhere inside:
 *   1. Child subtrees of lowercase `<style>...</style>` or `<script>...</script>`.
 *   2. `dangerouslySetInnerHTML` attribute expressions on any lowercase
 *      intrinsic HTML element (paired or self-closing).
 *
 * Known limitations (not caught):
 * - Computed element access such as `i18n['t'](...)`.
 * - `React.createElement('style' | 'script', ...)` / `jsx(...)` runtime calls.
 * - Values computed outside the JSX element via variables, props, or helper
 *   functions and passed into `<style>`, `<script>`, or `dangerouslySetInnerHTML`.
 * - Imperative DOM mutations (`element.innerHTML = ...`, `styleEl.textContent = ...`).
 *
 * Known false-positive scope:
 * - Unrelated member calls named `.t(...)` or locally shadowed identifiers
 *   matching translator names inside `<style>`, `<script>`, or
 *   `dangerouslySetInnerHTML` are flagged as violations.
 */

import path from 'node:path'

const RAW_HTML_ELEMENTS = new Set(['style', 'script'])
const TRANSLATOR_RETURN_HOOK_NAMES = new Set(['useTranslate', 'useMobileTranslation'])
const TRANSLATION_OBJECT_HOOK_NAMES = new Set(['useTranslation'])
const INTRINSIC_HTML_TAG_RE = /^[a-z]/
const RAW_ELEMENT_VIOLATIONS_BY_SCAN = new WeakMap()

function normalizePath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/')
}

function unwrapExpression(ts, node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function intrinsicHtmlTagName(ts, tagName) {
  return ts.isIdentifier(tagName) && INTRINSIC_HTML_TAG_RE.test(tagName.text) ? tagName.text : null
}

function recordImportTranslatorAliases(ts, statement, state, localizationFunctionNames) {
  if (
    !ts.isImportDeclaration(statement) ||
    !statement.importClause ||
    statement.importClause.isTypeOnly ||
    !statement.importClause.namedBindings ||
    !ts.isNamedImports(statement.importClause.namedBindings)
  ) {
    return
  }
  for (const element of statement.importClause.namedBindings.elements) {
    if (element.isTypeOnly) {
      continue
    }
    const imported = (element.propertyName ?? element.name).text
    const local = element.name.text
    if (localizationFunctionNames.has(imported)) {
      state.translatorNames.add(local)
    } else if (TRANSLATOR_RETURN_HOOK_NAMES.has(imported)) {
      state.translatorReturnHooks.add(local)
    } else if (TRANSLATION_OBJECT_HOOK_NAMES.has(imported)) {
      state.translationObjectHooks.add(local)
    }
  }
}

function recordVariableTranslatorAliases(ts, node, state) {
  if (!ts.isVariableDeclaration(node) || !node.initializer) {
    return
  }
  const init = unwrapExpression(ts, node.initializer)
  if (!ts.isCallExpression(init)) {
    return
  }
  const callee = unwrapExpression(ts, init.expression)
  const hookName = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : null
  if (!hookName) {
    return
  }

  if (ts.isIdentifier(node.name) && state.translatorReturnHooks.has(hookName)) {
    state.translatorNames.add(node.name.text)
    return
  }
  if (ts.isObjectBindingPattern(node.name) && state.translationObjectHooks.has(hookName)) {
    for (const element of node.name.elements) {
      if (element.dotDotDotToken || !ts.isIdentifier(element.name)) {
        continue
      }
      const property = element.propertyName ?? element.name
      if (ts.isIdentifier(property) && property.text === 't') {
        state.translatorNames.add(element.name.text)
      }
    }
  }
}

function isTranslatorCallExpression(ts, call, translatorNames) {
  const callee = unwrapExpression(ts, call.expression)
  if (ts.isIdentifier(callee)) {
    return translatorNames.has(callee.text)
  }
  if (ts.isPropertyAccessExpression(callee)) {
    return callee.name.text === 't' || translatorNames.has(callee.name.text)
  }
  return false
}

function finalizeRawElementGuard(
  ts,
  { filePath, root, sourceFile, guardState, pendingSinkCalls, violations }
) {
  if (!violations || !guardState || pendingSinkCalls.length === 0) {
    return
  }
  for (const { node, context } of pendingSinkCalls) {
    if (!isTranslatorCallExpression(ts, node, guardState.translatorNames)) {
      continue
    }
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    violations.push({
      filePath: normalizePath(root, filePath),
      line: position.line + 1,
      column: position.character + 1,
      context
    })
  }
}

/** Parses and walks a file once, invoking `onNode`/`onCall` while checking raw HTML sinks. */
export function scanSourceFileWithRawElementGuard(
  ts,
  filePath,
  sourceText,
  root,
  { localizationFunctionNames, violations, onNode, onCall }
) {
  const isJsx = filePath.endsWith('.tsx') || filePath.endsWith('.jsx')
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    isJsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  walkSourceFileWithRawElementGuard(ts, {
    filePath,
    root,
    sourceFile,
    isJsx,
    localizationFunctionNames,
    violations,
    onNode,
    onCall: (node) => onCall(node, sourceFile)
  })
}

/** Walks `sourceFile` once, invoking `onNode`/`onCall` while checking raw HTML sinks. */
export function walkSourceFileWithRawElementGuard(
  ts,
  { filePath, root, sourceFile, isJsx, localizationFunctionNames, violations, onNode, onCall }
) {
  const guardState = isJsx
    ? {
        translatorNames: new Set(localizationFunctionNames),
        translatorReturnHooks: new Set(TRANSLATOR_RETURN_HOOK_NAMES),
        translationObjectHooks: new Set(TRANSLATION_OBJECT_HOOK_NAMES)
      }
    : null
  const pendingSinkCalls = []

  if (guardState) {
    for (const statement of sourceFile.statements) {
      recordImportTranslatorAliases(ts, statement, guardState, localizationFunctionNames)
    }
  }

  function visitJsxAttributes(attributes, tagName, forbiddenContext) {
    for (const property of attributes.properties) {
      if (ts.isJsxAttribute(property)) {
        if (!property.initializer) {
          continue
        }
        const attrContext =
          forbiddenContext ??
          (tagName &&
          ts.isIdentifier(property.name) &&
          property.name.text === 'dangerouslySetInnerHTML'
            ? `<${tagName} dangerouslySetInnerHTML>`
            : null)
        visit(property.initializer, attrContext)
      } else {
        visit(property, forbiddenContext)
      }
    }
  }

  function visit(node, forbiddenContext = null) {
    onNode?.(node)
    if (guardState) {
      recordVariableTranslatorAliases(ts, node, guardState)
    }

    if (ts.isCallExpression(node)) {
      if (violations && forbiddenContext && guardState) {
        pendingSinkCalls.push({ node, context: forbiddenContext })
      }
      onCall(node)
    }

    if (guardState && ts.isJsxElement(node)) {
      const tagName = intrinsicHtmlTagName(ts, node.openingElement.tagName)
      visitJsxAttributes(node.openingElement.attributes, tagName, forbiddenContext)
      const childContext =
        forbiddenContext ?? (tagName && RAW_HTML_ELEMENTS.has(tagName) ? `<${tagName}>` : null)
      for (const child of node.children) {
        visit(child, childContext)
      }
      return
    }
    if (guardState && ts.isJsxSelfClosingElement(node)) {
      const tagName = intrinsicHtmlTagName(ts, node.tagName)
      visitJsxAttributes(node.attributes, tagName, forbiddenContext)
      return
    }

    ts.forEachChild(node, (child) => visit(child, forbiddenContext))
  }

  visit(sourceFile, null)
  finalizeRawElementGuard(ts, {
    filePath,
    root,
    sourceFile,
    guardState,
    pendingSinkCalls,
    violations
  })
}

export function attachRawElementScanViolations(scan, violations) {
  RAW_ELEMENT_VIOLATIONS_BY_SCAN.set(scan, violations)
  if (scan?.references) {
    RAW_ELEMENT_VIOLATIONS_BY_SCAN.set(scan.references, violations)
  }
}

export function reportRawElementTranslationViolations(references) {
  const violations = RAW_ELEMENT_VIOLATIONS_BY_SCAN.get(references) ?? []
  if (violations.length === 0) {
    return false
  }
  console.error(
    'Translation calls are forbidden inside <style>, <script>, or dangerouslySetInnerHTML.'
  )
  console.error('')
  console.error(
    violations
      .map(
        (violation) =>
          `${violation.filePath}:${violation.line}:${violation.column} translation call inside ${violation.context}`
      )
      .join('\n')
  )
  return true
}

export { shownDefault } from './quibo-locale-overlay.mjs'
