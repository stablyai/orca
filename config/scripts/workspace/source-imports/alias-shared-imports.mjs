#!/usr/bin/env node
// Rewrites relative imports of src/shared modules to `#shared/*`; JSON and assets stay relative.
// Usage: node config/scripts/workspace/source-imports/alias-shared-imports.mjs <folder-or-file>...

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript-api'
import { listTrackedFiles } from '../../static-analysis/ratchet-baseline/ratchet-baseline.mjs'

const SHARED = 'src/shared/'
// Metro, the cloud packages and src/packages do not see the root manifest that defines `#shared/*`.
const ALIASED_ROOTS = /^src\/(?:main|preload|renderer|cli|wsl-guest)\//
// electron-vite's config loader externalizes `#` specifiers, and the config imports these.
const LOADED_BY_ELECTRON_VITE_CONFIG = new Set([
  'src/main/ipc/pty/host-env/inherited-orca-identity-env.ts',
  'src/main/ipc/pty/host-env/spawn-env-keys.ts'
])
const SOURCE = /\.[cm]?tsx?$/
const LOADER = /^(?:require|import|vi\.\w+)$/

function isModuleSpecifier(node, source) {
  const { parent } = node
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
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

export function aliasSharedImports(file, contents, exists) {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
  const edits = []
  const visit = (node) => {
    if (ts.isStringLiteral(node) && node.text.startsWith('.') && isModuleSpecifier(node, source)) {
      const target = path.posix.join(path.posix.dirname(file), node.text)
      const stem = target.replace(/\.ts$/, '')
      if (target.startsWith(SHARED) && exists(`${stem}.ts`)) {
        edits.push([
          node.getStart(source) + 1,
          node.end - 1,
          `#shared/${stem.slice(SHARED.length)}`
        ])
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edits.reduceRight(
    (text, [start, end, specifier]) => text.slice(0, start) + specifier + text.slice(end),
    contents
  )
}

const targets = process.argv.slice(2)
if (targets.length === 0) {
  throw new Error('Name the folders or files to rewrite.')
}
let changed = 0
for (const file of listTrackedFiles(process.cwd(), targets)) {
  if (!ALIASED_ROOTS.test(file) || !SOURCE.test(file) || LOADED_BY_ELECTRON_VITE_CONFIG.has(file)) {
    continue
  }
  const contents = readFileSync(file, 'utf8')
  const rewritten = aliasSharedImports(file, contents, existsSync)
  if (rewritten !== contents) {
    writeFileSync(file, rewritten)
    changed += 1
  }
}
console.log(`Rewrote ${changed} files. Run oxfmt on them next.`)
