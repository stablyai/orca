import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RegExpParser, visitRegExpAST } from '@eslint-community/regexpp'
import ts from 'typescript-api'

const appJson = join(fileURLToPath(new URL('../../../..', import.meta.url)), 'mobile', 'app.json')

// Xcode 27 builds nothing below iOS 15, so features iOS 15 already had need no entry below.
const OLDEST_DECLARABLE_IOS = '15.0'
// The iOS that page-ios-too-old.ts probes for (regex lookbehind); it must move with the minimum.
const PAGE_GATE_IOS = '16.4'

/** The App Store minimum: app.json's ios.deploymentTarget, which Expo writes into the Xcode app target. */
export function readMobileIosMinimum(path = appJson) {
  const minimum = JSON.parse(readFileSync(path, 'utf8')).expo?.ios?.deploymentTarget
  if (typeof minimum !== 'string' || !/^\d+(\.\d+)?$/.test(minimum)) {
    throw new Error(`${path} declares no expo.ios.deploymentTarget like "16.4"`)
  }
  if (compareIosVersions(minimum, OLDEST_DECLARABLE_IOS) < 0) {
    throw new Error(`expo.ios.deploymentTarget ${minimum} is below iOS ${OLDEST_DECLARABLE_IOS}`)
  }
  if (minimum !== PAGE_GATE_IOS) {
    throw new Error(
      `expo.ios.deploymentTarget is ${minimum}, but the page's too-old check probes for iOS ${PAGE_GATE_IOS}; ` +
        'change webKitRunsThePage() in page-ios-too-old.ts and PAGE_GATE_IOS together with it'
    )
  }
  return minimum
}

// Orca Mobile 0.0.65, the last build before Expo SDK 58, installs on iOS 15.1 and still loads this page.
// The scripts that run before any route must work there too, so those phones hear they need a newer iOS.
const OLDEST_INSTALLED_IOS = '15.1'

/** What the scripts that run before any route are held to: the oldest iOS still running Orca. */
export function entryIosMinimum(minimum) {
  return compareIosVersions(minimum, OLDEST_INSTALLED_IOS) < 0 ? minimum : OLDEST_INSTALLED_IOS
}

function compareIosVersions(left, right) {
  const [leftMajor, leftMinor = 0] = left.split('.').map(Number)
  const [rightMajor, rightMinor = 0] = right.split('.').map(Number)
  return leftMajor - rightMajor || leftMinor - rightMinor
}

// The first iOS whose WebKit has each feature, from MDN browser-compat-data's safari_ios.
export const IOS_FEATURE_SINCE = {
  'regex lookbehind': '16.4',
  'regex d flag': '15.0',
  'regex v flag': '17.0',
  'regex duplicate named groups': '17.0',
  'regex modifiers': '26.0',
  'class static block': '16.4',
  'private #name in object': '15.0',
  'private method': '15.0',
  'top-level await': '15.0',
  'using declaration': '27.3',
  structuredClone: '15.4',
  'Object.hasOwn': '15.4',
  'AbortSignal.timeout': '16.0',
  'Array.fromAsync': '16.4',
  'Atomics.waitAsync': '16.4',
  'URL.canParse': '17.0',
  'Response.json': '17.0',
  'Object.groupBy': '17.4',
  'Map.groupBy': '17.4',
  'Promise.withResolvers': '17.4',
  'AbortSignal.any': '17.4',
  'URL.parse': '18.0',
  'Promise.try': '18.2',
  'RegExp.escape': '18.2',
  'Uint8Array.fromBase64': '18.2',
  'Uint8Array.fromHex': '18.2',
  'Error.isError': '18.4',
  'Iterator.from': '18.4',
  'Math.sumPrecise': '26.2'
}

// Statics whose receiver names them, so a call is unambiguous. Prototype methods (Set#union,
// Array#at) are not: a minified receiver could be any object with a method of that name.
// Array#toSorted/toReversed/toSpliced/with and Set#union/intersection/difference/... are also
// polyfilled at startup by install-older-webview-polyfills.ts for older WebViews.
const LOOKBEHIND_IN_TEXT = /\(\?<[=!]/

const regexParser = new RegExpParser({ ecmaVersion: 2025 })

function flagFeatures(flags) {
  return [
    ...(flags.includes('d') ? ['regex d flag'] : []),
    ...(flags.includes('v') ? ['regex v flag'] : [])
  ]
}

function regexFeatures(pattern, flags) {
  const found = new Set(flagFeatures(flags))
  const ast = regexParser.parsePattern(pattern, 0, pattern.length, {
    unicode: flags.includes('u'),
    unicodeSets: flags.includes('v')
  })
  const names = new Set()
  visitRegExpAST(ast, {
    onAssertionEnter(node) {
      if (node.kind === 'lookbehind') {
        found.add('regex lookbehind')
      }
    },
    onCapturingGroupEnter(node) {
      if (node.name === null) {
        return
      }
      if (names.has(node.name)) {
        found.add('regex duplicate named groups')
      }
      names.add(node.name)
    },
    onModifiersEnter() {
      found.add('regex modifiers')
    }
  })
  return found
}

const isFunctionBoundary = (node) =>
  ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)

// A regex feature probe: the RegExp is the whole try block, and the catch does not rethrow.
function isRegexProbe(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isFunctionBoundary(parent)) {
      return false
    }
    if (ts.isBlock(parent)) {
      const tryStatement = parent.parent
      return (
        ts.isTryStatement(tryStatement) &&
        tryStatement.tryBlock === parent &&
        parent.statements.length === 1 &&
        tryStatement.catchClause !== undefined &&
        !containsThrow(tryStatement.catchClause.block)
      )
    }
  }
  return false
}

function containsThrow(node) {
  return ts.isThrowStatement(node) || (ts.forEachChild(node, containsThrow) ?? false)
}

function unwrapParens(node) {
  let current = node
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression
  }
  return current
}

const GLOBAL_RECEIVERS = new Set(['globalThis', 'window', 'self'])

function isFeatureExpr(expr, name) {
  const inner = unwrapParens(expr)
  if (!name.includes('.')) {
    return (
      (ts.isIdentifier(inner) && inner.text === name) ||
      (ts.isPropertyAccessExpression(inner) &&
        ts.isIdentifier(inner.expression) &&
        GLOBAL_RECEIVERS.has(inner.expression.text) &&
        inner.name.text === name)
    )
  }
  const [receiver, prop] = name.split('.')
  return (
    ts.isPropertyAccessExpression(inner) &&
    ts.isIdentifier(inner.expression) &&
    inner.expression.text === receiver &&
    inner.name.text === prop
  )
}

function isUndefinedExpr(expr) {
  const inner = unwrapParens(expr)
  return (ts.isIdentifier(inner) && inner.text === 'undefined') || ts.isVoidExpression(inner)
}

function isAbsentValueForOp(expr, op) {
  if (isUndefinedExpr(expr)) {
    return true
  }
  // Only loose `== null` / `!= null` checks `undefined`; strict `!== null` passes for `undefined`.
  return (
    unwrapParens(expr).kind === ts.SyntaxKind.NullKeyword &&
    (op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken)
  )
}

function isTypeOfFeature(expr, name) {
  const inner = unwrapParens(expr)
  return ts.isTypeOfExpression(inner) && isFeatureExpr(inner.expression, name)
}

function stringLiteralText(expr) {
  const inner = unwrapParens(expr)
  return ts.isStringLiteralLike(inner) ? inner.text : undefined
}

const EQ_OPS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken])
const NEQ_OPS = new Set([
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken
])

// Does `expr` evaluating to `wantTruthy` prove that `name` exists on the selected branch?
function testProvesFeature(expr, name, wantTruthy) {
  const inner = unwrapParens(expr)
  if (ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken) {
    return testProvesFeature(inner.operand, name, !wantTruthy)
  }
  if (isFeatureExpr(inner, name)) {
    return wantTruthy
  }
  if (!ts.isBinaryExpression(inner)) {
    return false
  }
  const op = inner.operatorToken.kind
  if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
    return (
      wantTruthy &&
      (testProvesFeature(inner.left, name, true) || testProvesFeature(inner.right, name, true))
    )
  }
  if (op === ts.SyntaxKind.BarBarToken) {
    return (
      !wantTruthy &&
      (testProvesFeature(inner.left, name, false) || testProvesFeature(inner.right, name, false))
    )
  }
  if (op === ts.SyntaxKind.InKeyword && name.includes('.')) {
    const [receiver, prop] = name.split('.')
    return (
      wantTruthy &&
      stringLiteralText(inner.left) === prop &&
      ts.isIdentifier(unwrapParens(inner.right)) &&
      unwrapParens(inner.right).text === receiver
    )
  }
  const isEq = EQ_OPS.has(op)
  const isNeq = NEQ_OPS.has(op)
  if (isEq || isNeq) {
    const pair = isTypeOfFeature(inner.left, name)
      ? stringLiteralText(inner.right)
      : isTypeOfFeature(inner.right, name)
        ? stringLiteralText(inner.left)
        : undefined
    if (pair === 'function') {
      return isEq ? wantTruthy : !wantTruthy
    }
    if (pair === 'undefined') {
      return isNeq ? wantTruthy : !wantTruthy
    }
    const comparedToAbsent =
      (isFeatureExpr(inner.left, name) && isAbsentValueForOp(inner.right, op)) ||
      (isFeatureExpr(inner.right, name) && isAbsentValueForOp(inner.left, op))
    if (comparedToAbsent) {
      return isNeq ? wantTruthy : !wantTruthy
    }
  }
  // esbuild minifies `typeof x !== "undefined"` to `typeof x < "u"` (or `"u" > typeof x`).
  if (op === ts.SyntaxKind.LessThanToken || op === ts.SyntaxKind.GreaterThanToken) {
    if (isTypeOfFeature(inner.left, name) && stringLiteralText(inner.right) === 'u') {
      return op === ts.SyntaxKind.LessThanToken ? wantTruthy : !wantTruthy
    }
    if (stringLiteralText(inner.left) === 'u' && isTypeOfFeature(inner.right, name)) {
      return op === ts.SyntaxKind.GreaterThanToken ? wantTruthy : !wantTruthy
    }
  }
  return false
}

// A static behind a test whose selected branch proves it exists (`typeof X.y === "function" && …`,
// `typeof X.y !== "function" ? … : X.y()`), or called as `X.y?.()`. Receiver-only `X?.y()` is not enough.
function isFeatureTested(node, name) {
  if (node.questionDotToken !== undefined) {
    return true
  }
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (isFunctionBoundary(parent)) {
      return false
    }
    let test
    let wantTruthy
    if (ts.isIfStatement(parent) && parent.expression !== child) {
      test = parent.expression
      wantTruthy = parent.thenStatement === child
    } else if (ts.isConditionalExpression(parent) && parent.condition !== child) {
      test = parent.condition
      wantTruthy = parent.whenTrue === child
    } else if (
      ts.isBinaryExpression(parent) &&
      parent.right === child &&
      (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      test = parent.left
      wantTruthy = parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    }
    if (test !== undefined && testProvesFeature(test, name, wantTruthy)) {
      return true
    }
  }
  return false
}

// A RegExp built from a string: its literal parts, the pattern with substitutions as plain letters
// (undefined when the pattern is not literal text), and its flags.
function constructedPattern(node) {
  const [source, flags] = node.arguments ?? []
  const parts = !source
    ? undefined
    : ts.isStringLiteralLike(source)
      ? [source]
      : ts.isTemplateExpression(source)
        ? [source.head, ...source.templateSpans.map((span) => span.literal)]
        : undefined
  return {
    parts: parts ?? [],
    text: parts?.map((part) => part.text).join('x'),
    flags: flags && ts.isStringLiteralLike(flags) ? flags.text : ''
  }
}

function calleeName(node) {
  const callee = node.expression
  if (ts.isIdentifier(callee)) {
    return callee.text
  }
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    return `${callee.expression.text}.${callee.name.text}`
  }
  return undefined
}

function parseBuiltScript(source, assetPath) {
  const sourceFile = ts.createSourceFile(
    assetPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  )
  const [diagnostic] = sourceFile.parseDiagnostics
  if (diagnostic !== undefined) {
    throw new Error(
      `${assetPath} could not be parsed: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`
    )
  }
  return sourceFile
}

/** A literal no parser accepts fails; a built pattern may only read oddly with its substitutions. */
function literalRegexFeatures(node, assetPath) {
  const end = node.text.lastIndexOf('/')
  const pattern = node.text.slice(1, end)
  const flags = node.text.slice(end + 1)
  try {
    return regexFeatures(pattern, flags)
  } catch (error) {
    throw new Error(
      `${assetPath} has a regex no engine accepts: /${pattern}/${flags}: ${error.message}`
    )
  }
}

function constructedRegexFeatures({ text, flags }) {
  // A pattern built at runtime still shows its flags.
  if (text === undefined) {
    return flagFeatures(flags)
  }
  try {
    return regexFeatures(text, flags)
  } catch {
    return [...flagFeatures(flags), ...(LOOKBEHIND_IN_TEXT.test(text) ? ['regex lookbehind'] : [])]
  }
}

/** The dated feature this node itself is, apart from regex literals and RegExp calls. */
function featureOfNode(node) {
  if (
    (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
    LOOKBEHIND_IN_TEXT.test(node.text)
  ) {
    // Patterns assembled from parts reach RegExp through variables, so any lookbehind text counts.
    return 'regex lookbehind'
  }
  if (ts.isClassStaticBlockDeclaration(node)) {
    return 'class static block'
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
    ts.isPrivateIdentifier(node.left)
  ) {
    return 'private #name in object'
  }
  if (
    (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) &&
    ts.isPrivateIdentifier(node.name)
  ) {
    return 'private method'
  }
  if (
    (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier)) &&
    ts.findAncestor(node.parent, isFunctionBoundary) === undefined
  ) {
    return 'top-level await'
  }
  if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0) {
    return 'using declaration'
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node)
    return Object.hasOwn(IOS_FEATURE_SINCE, name) && !isFeatureTested(node, name) ? name : undefined
  }
  return undefined
}

/**
 * Every feature in one built script that WebKit before `minimum` lacks: syntax that stops the chunk
 * parsing, regex features in literals and in the strings RegExp is built from, and static built-ins.
 */
export function findFeaturesPastIosMinimum(source, assetPath, minimum) {
  const found = []
  const report = (feature, node) => {
    const since = IOS_FEATURE_SINCE[feature]
    if (compareIosVersions(since, minimum) > 0) {
      found.push({ feature, since, text: node.getText().slice(0, 120) })
    }
  }
  const reportAll = (features, node) => {
    for (const feature of features) {
      report(feature, node)
    }
  }
  // A RegExp's own pattern text is read once, as a pattern, not again as lookbehind text.
  const readPatterns = new Set()
  const visit = (node) => {
    if (readPatterns.has(node)) {
      return
    }
    if (ts.isRegularExpressionLiteral(node)) {
      reportAll(literalRegexFeatures(node, assetPath), node)
    } else if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      calleeName(node) === 'RegExp'
    ) {
      const pattern = constructedPattern(node)
      for (const part of pattern.parts) {
        readPatterns.add(part)
      }
      // A probe may use what it tests for.
      if (!isRegexProbe(node)) {
        reportAll(constructedRegexFeatures(pattern), node)
      }
    } else {
      const feature = featureOfNode(node)
      if (feature !== undefined) {
        report(feature, node)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parseBuiltScript(source, assetPath))
  return found
}
