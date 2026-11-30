import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  parseCountBaseline,
  parseCountNotes,
  readTrackedSources,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { stripCommentsAndQuotedStrings } from './check-workspace-record-read-ratchet.mjs'

// Ratchet the renderer's checks for a viewed teammate's workspace downward: it is a workspace its
// view environment owns, so the paired paths act on it; a per-site check re-routes it by hand.

const BASELINE_PATH = 'config/person-workspace-key-check-baseline.txt'
const SCAN_ROOTS = ['src/renderer/src/']
const FIX =
  "route the act through its owner (resolveOwner gives the view environment); a check that must stay needs a row with a '# why'"
// The person key itself, and the view environment's id that stands for it: called, or handed along.
const CHECK = /\b(?:isPersonWorkspaceKey|isTeammateViewOwner|teammateViewKeyOf)\b/g
const IMPORT = /^\s*(?:import|export)\s[^;]*?\sfrom\s*['"][^'"]+['"]/gm

export function isScannedFile(rel) {
  return (
    /\.tsx?$/.test(rel) &&
    !rel.endsWith('.d.ts') &&
    !/\.(?:test|spec)\.tsx?$|fixture|test-harness|test-support/.test(rel)
  )
}

export function countPersonWorkspaceKeyChecks(text) {
  return [...stripCommentsAndQuotedStrings(text.replace(IMPORT, '')).matchAll(CHECK)].length
}

export function collectPersonWorkspaceKeyChecks(root = process.cwd()) {
  const counts = new Map()
  for (const [rel, text] of readTrackedSources(root, SCAN_ROOTS, isScannedFile)) {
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
        "# Renderer checks for a viewed teammate's workspace per file: isPersonWorkspaceKey, and the view",
        '# environment predicates (isTeammateViewOwner, teammateViewKeyOf).',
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
