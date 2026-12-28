import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  countPerFile,
  isProductTypeScriptPath,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { stripComments } from '../../ratchet-baseline/strip-comments.mjs'

// Ratchet retirements lacking exit proof and ownership drops outside finishPtyShutdown downward: both can lose the stop handle while processes live.

const BASELINE_PATH = 'config/unproven-pty-retirement-baseline.txt'
const SCAN_ROOTS = ['src']
const UNPROVEN_RETIREMENT = /\bPtyRetirementWithoutProof\.because\(|\bptyOwnership\.delete\(/g

export function isScannedPath(rel) {
  return (
    isProductTypeScriptPath(rel) &&
    // The one evidence-taking ownership drop.
    rel !== 'src/main/ipc/pty/provider/liveness.ts'
  )
}

export function countUnprovenPtyRetirements(sourceText, file) {
  return stripComments(sourceText, file).match(UNPROVEN_RETIREMENT)?.length ?? 0
}

export function collectUnprovenPtyRetirementCounts(root = process.cwd()) {
  return countPerFile(
    readTrackedSourcesMatching(
      root,
      SCAN_ROOTS,
      ['PtyRetirementWithoutProof.because(', 'ptyOwnership.delete('],
      isScannedPath
    ),
    countUnprovenPtyRetirements
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'unproven-pty-retirement',
      baselinePath: BASELINE_PATH,
      header: [
        '# PTY retirements on no exit proof per file: PtyRetirementWithoutProof.because, and raw',
        '# ptyOwnership.delete outside finishPtyShutdown. This is a RATCHET: counts may only go DOWN.',
        '# Retire through finishPtyShutdown on a PtyExitProof, or record the stop durably first.',
        '# Prune after a fix: pnpm check:unproven-pty-retirement-ratchet --prune'
      ],
      collect: collectUnprovenPtyRetirementCounts,
      unit: 'unproven PTY retirement(s)',
      fix: [
        'Retire a PTY through finishPtyShutdown on a PtyExitProof (src/main/pty/process-retirement/pty-exit-proof.ts), or',
        'keep its ownership until one arrives. A close the host cannot answer must read unverifiable.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
