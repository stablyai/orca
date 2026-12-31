import path from 'node:path'
import ts from 'typescript-api'

const SHARED = 'src/shared/'
// The root manifest defines `#shared/*`, mobile/tsconfig.json for mobile; the cloud packages and src/packages see neither.
const ALIASED_ROOTS = /^(?:mobile|tests|src\/(?:main|preload|renderer|cli|wsl-guest))\//
// electron-vite's config loader externalizes `#` specifiers, and its configs import these, directly or not.
const LOADED_BY_ELECTRON_VITE_CONFIG = new Set([
  'src/main/memory/host-malloc-tunables.ts',
  'src/main/pty/host-env/inherited-orca-identity-env.ts',
  'src/main/pty/host-env/spawn-env-keys.ts',
  'src/main/startup/process-failure/bootstrap-fatal-exit-guard.ts',
  'tests/e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile.ts',
  'tests/tools/native-chat-lab/launch/lab-profile.ts'
])
// A cloud test, the desktop web typecheck and the e2e typecheck read these without mobile's mapping.
const READ_OUTSIDE_MOBILE = new Set([
  'mobile/src/pairing/mobile-relay-invite-director.ts',
  'mobile/src/transport/connection/mobile-runtime-client-capabilities.ts',
  'mobile/src/worktree/agent-lineage/worktree-agent-child-rows.ts'
])
const SOURCE = /\.[cm]?tsx?$/
// Its generator writes the import.
const GENERATED = /\.generated\.ts$/
const LOADER = /^(?:require|require\.resolve|import|vi\.\w+)$/

/** Whether `file` can import src/shared as `#shared/*`. */
export function canAliasSharedImports(file) {
  return (
    ALIASED_ROOTS.test(file) &&
    SOURCE.test(file) &&
    !GENERATED.test(file) &&
    !LOADED_BY_ELECTRON_VITE_CONFIG.has(file) &&
    !READ_OUTSIDE_MOBILE.has(file)
  )
}

function isModuleSpecifier(node, source) {
  const { parent } = node
  if (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent)
  ) {
    return true
  }
  if (ts.isLiteralTypeNode(parent)) {
    return ts.isImportTypeNode(parent.parent)
  }
  return (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    LOADER.test(parent.expression.getText(source))
  )
}

/**
 * The relative imports of src/shared modules in `file`, in source order, each with its `#shared/*` name.
 * `exists` answers for a repo path; JSON and assets have no `#shared/*` name, so they are left out.
 */
export function findRelativeSharedImports(file, contents, exists) {
  if (!canAliasSharedImports(file) || !contents.includes('/shared/')) {
    return []
  }
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
  const found = []
  const visit = (node) => {
    if (
      ts.isStringLiteralLike(node) &&
      node.text.startsWith('.') &&
      isModuleSpecifier(node, source)
    ) {
      const target = path.posix.join(path.posix.dirname(file), node.text)
      const stem = target.replace(/\.ts$/, '')
      if (target.startsWith(SHARED) && exists(`${stem}.ts`)) {
        const start = node.getStart(source) + 1
        found.push({
          start,
          end: node.end - 1,
          line: source.getLineAndCharacterOfPosition(start).line + 1,
          specifier: node.text,
          alias: `#shared/${stem.slice(SHARED.length)}`
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

export function rewriteSharedImports(contents, imports) {
  return imports.reduceRight(
    (text, { start, end, alias }) => text.slice(0, start) + alias + text.slice(end),
    contents
  )
}
