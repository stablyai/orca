import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { isVendoredSource } from '../../repository-layout/vendored-source.mjs'
import { runStrictCheck } from '../../ratchet-baseline/ratchet-baseline.mjs'

// Names like `helpers`, `misc` or `terminal-utils` say nothing about their contents and become dumping
// grounds. A vague folder is reported once, not once per file in it.

const SOURCE_PATHSPECS = ['src', 'mobile/src', 'tests', 'config/scripts', 'cloud']
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|swift|kt|rs)$/
const VAGUE_SEGMENT = /(?:^|[-_.])(?:helpers|utils?|misc)(?:[-_.]|$)/i
// Also camelCase and PascalCase names such as `tabHelpers`, `utilsFoo`, `parseHTMLUtils` or `StringUtils.swift`.
const VAGUE_CAMEL_SEGMENT =
  /(?:^|[A-Za-z0-9])(?:Helpers|Utils?|Misc)(?:[A-Z_.-]|$)|(?:^|[-_.])(?:helpers|utils?|misc)[A-Z]/

export function vagueModuleEntry(file) {
  if (!SOURCE_FILE.test(file) || isVendoredSource(file)) {
    return null
  }
  const segments = file.split('/')
  for (let index = 0; index < segments.length; index++) {
    const name =
      index === segments.length - 1 ? segments[index].replace(/\.[^.]+$/, '') : segments[index]
    if (VAGUE_SEGMENT.test(name) || VAGUE_CAMEL_SEGMENT.test(name)) {
      return segments.slice(0, index + 1).join('/')
    }
  }
  return null
}

// Untracked files count too: a new vague name is created, not committed, before the gate runs.
function listSourceFiles(root) {
  return execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...SOURCE_PATHSPECS],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
    .split('\0')
    .filter(Boolean)
}

// A committed path missing from the working tree is a pending delete or rename, so --prune drops
// it before staging. A staged addition missing from the working tree still ships, so it counts.
function isInHead(root, file) {
  try {
    execFileSync('git', ['cat-file', '-e', `HEAD:${file}`], { cwd: root, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function collectVagueModuleEntries(root = process.cwd()) {
  const entries = new Set()
  for (const file of listSourceFiles(root)) {
    const entry = vagueModuleEntry(file)
    // Stat only matches: statting every listed file costs seconds.
    if (entry && (existsSync(path.join(root, file)) || !isInHead(root, file))) {
      entries.add(entry)
    }
  }
  return [...entries].sort()
}

export function main(root = process.cwd()) {
  return runStrictCheck({
    name: 'vague-module-name',
    violations: collectVagueModuleEntries(root).map((entry) => `Vague name: ${entry}`),
    fix: [
      'Name the file or folder after what it contains (e.g. `tab-group-state.ts`, not `tabs-helpers.ts`).',
      'If it holds several unrelated things, split it.'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
