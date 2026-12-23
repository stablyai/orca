import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  parseCountBaseline,
  parseCountNotes,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { stripCommentsAndQuotedStrings } from './check-workspace-record-read-ratchet.mjs'

// Ratchet the renderer's checks for a viewed teammate's workspace downward: it is a workspace its
// view environment owns, so the paired paths act on it; a per-site check re-routes it by hand.

const BASELINE_PATH = 'config/person-workspace-key-check-baseline.txt'
const SCAN_ROOTS = ['src/renderer/src/']
const FIX =
  "route the act through its owner (resolveOwner gives the view environment); a check that must stay needs a row with a '# why'"
// Person-key and view-environment predicates, plus raw prefix literals (`person:` / `teammate-view:`).
const CHECK_NAMES = [
  'isPersonWorkspaceKey',
  'parsePersonWorkspaceKey',
  'homeOfPersonWorkspace',
  'isTeammateViewOwner',
  'teammateViewKeyOf',
  'isTeammateViewEnvironment',
  'isTeammateViewSelector',
  'answersAsTeammateDevice',
  'teammateViewStatus',
  'teammateViewStatusEntry',
  'subscribeTeammateViewStatus'
]
const CHECK_NAME_SET = new Set(CHECK_NAMES)
const CHECK = new RegExp(`\\b(?:${CHECK_NAMES.join('|')})\\b`, 'g')
// Strip only ESM import and re-export declarations (never `export function`/`export const` bodies).
const IMPORT_DECL =
  /^\s*import\s+(?:type\s+)?(?:[\w$*,\s]+|\{[^}]*\}|[\w$]+\s*,\s*(?:\*\s+as\s+[\w$]+|\{[^}]*\}))\s+from\s*['"][^'"]+['"]\s*;?/gm
const REEXPORT_DECL =
  /^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s*['"][^'"]+['"]\s*;?/gm
const ALIAS_SPECIFIER = /\b([\w$]+)\s+as\s+([\w$]+)\b/g
const RAW_PREFIX_LITERAL = /['"`](?:person:|teammate-view:)/g
const WILDCARD_REEXPORT_FROM_IDENTITY =
  /^\s*export\s+\*(?:\s+as\s+[\w$]+)?\s+from\s*['"][^'"]*(?:person-workspace-key|teammate-view-owner-name|teammate-view-environment)['"]\s*;?$/
const TYPE_REEXPORT_DECL = /^\s*export\s+type\b/

function stripCommentsKeepingStrings(text) {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === "'" || char === '"' || char === '`') {
      let j = i + 1
      while (j < text.length && text[j] !== char && (char === '`' || text[j] !== '\n')) {
        j += text[j] === '\\' ? 2 : 1
      }
      out += text.slice(i, j + 1)
      i = j
    } else if (char === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i)
      i = end === -1 ? text.length : end - 1
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end === -1 ? text.length : end + 1
      out += ' '
    } else {
      out += char
    }
  }
  return out
}

function collectAliasedCheckNames(text) {
  const aliases = new Set()
  for (const match of text.matchAll(IMPORT_DECL)) {
    const brace = match[0].match(/\{([^}]*)\}/)
    if (!brace) {
      continue
    }
    for (const spec of brace[1].matchAll(ALIAS_SPECIFIER)) {
      if (CHECK_NAME_SET.has(spec[1]) && !CHECK_NAME_SET.has(spec[2])) {
        aliases.add(spec[2])
      }
    }
  }
  return aliases
}

export function isScannedFile(rel) {
  return (
    /\.tsx?$/.test(rel) &&
    !rel.endsWith('.d.ts') &&
    !/\.(?:test|spec)\.tsx?$|fixture|test-harness|test-support/.test(rel)
  )
}

function countReexportedCheckNames(text) {
  let count = 0
  for (const match of text.matchAll(REEXPORT_DECL)) {
    const statement = match[0]
    if (TYPE_REEXPORT_DECL.test(statement)) {
      continue
    }
    const brace = statement.match(/\{([^}]*)\}/)
    if (brace) {
      count += [...brace[1].matchAll(CHECK)].length
    } else if (WILDCARD_REEXPORT_FROM_IDENTITY.test(statement)) {
      count += 1
    }
  }
  return count
}

export function countPersonWorkspaceKeyChecks(text) {
  const withoutComments = stripCommentsKeepingStrings(text)
  const aliases = collectAliasedCheckNames(withoutComments)
  let count = countReexportedCheckNames(withoutComments)
  const body = withoutComments.replace(IMPORT_DECL, '').replace(REEXPORT_DECL, '')
  const codeWithoutStrings = stripCommentsAndQuotedStrings(body)
  count += [...codeWithoutStrings.matchAll(CHECK)].length
  if (aliases.size > 0) {
    const escaped = [...aliases].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const aliasPattern = new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'g')
    count += [...codeWithoutStrings.matchAll(aliasPattern)].length
  }
  count += [...body.matchAll(RAW_PREFIX_LITERAL)].length
  return count
}

const GREP_NEEDLES = [
  ...CHECK_NAMES,
  'person:',
  'teammate-view:',
  'person-workspace-key',
  'teammate-view-owner-name',
  'teammate-view-environment'
]

export function collectPersonWorkspaceKeyChecks(root = process.cwd()) {
  const counts = new Map()
  for (const [rel, text] of readTrackedSourcesMatching(
    root,
    SCAN_ROOTS,
    GREP_NEEDLES,
    isScannedFile
  )) {
    const count = countPersonWorkspaceKeyChecks(text)
    if (count > 0) {
      counts.set(rel, count)
    }
  }
  return counts
}

export function unexplainedRows(text) {
  const notes = parseCountNotes(text)
  return [...parseCountBaseline(text).keys()].filter((file) => !notes.has(file))
}

export function main(root = process.cwd(), arg = undefined) {
  const baselineFile = path.join(root, BASELINE_PATH)
  const unexplained = fs.existsSync(baselineFile)
    ? unexplainedRows(fs.readFileSync(baselineFile, 'utf8'))
    : []
  for (const file of unexplained) {
    console.error(`${BASELINE_PATH}: ${file} has no '# why'. ${FIX}.`)
  }
  const status = runCountRatchet(
    {
      name: 'person-workspace-key-check',
      baselinePath: BASELINE_PATH,
      unit: "check(s) for a teammate's viewed workspace",
      header: [
        "# Renderer checks for a viewed teammate's workspace per file: person-key predicates",
        '# (isPersonWorkspaceKey, parsePersonWorkspaceKey, homeOfPersonWorkspace), view-environment',
        '# predicates (isTeammateViewOwner, teammateViewKeyOf, isTeammateViewEnvironment,',
        '# isTeammateViewSelector, answersAsTeammateDevice, teammateViewStatus*), aliased imports,',
        '# and raw person:/teammate-view: prefix literals.',
        '# This is a RATCHET: counts may only go DOWN, and no new file may check. The workspace is owned',
        '# by its view environment, so acts take the paired paths. Each row: count, file, trailing # why.',
        '# Prune after a fix: pnpm check:person-workspace-key-check-ratchet --prune'
      ],
      collect: collectPersonWorkspaceKeyChecks,
      fix: [FIX]
    },
    root,
    arg
  )
  return unexplained.length > 0 && arg !== '--prune' ? 1 : status
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
