import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  countPerFile,
  isProductTypeScriptPath,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { stripCommentsAndLiteralText } from '../../ratchet-baseline/strip-comments.mjs'

// Web links from Orca's UI go through openAppHttpLink so they honour the link setting (#28692).

const BASELINE_PATH = 'config/direct-link-open-baseline.txt'
const SCAN_ROOTS = ['src/renderer/src']
const HEADER = [
  '# Direct system-browser opens (shell.openUrl / window.open) per renderer file.',
  '# This is a RATCHET: counts may only go DOWN. Open web links with openAppHttpLink',
  '# (src/renderer/src/lib/browser/navigation/app-http-link-open.ts). Only sign-in, API-token and star-Orca',
  '# pages, explicit "open in default browser" actions, Orca installer recovery, port',
  '# opens that route themselves, chat links whose owner is unresolved and windows',
  '# without a workspace browser stay here.',
  '# Prune after a fix: pnpm check:direct-link-open-ratchet --prune'
]

const DIRECT_OPEN = /\bshell\.openUrl\(|\bwindow\.open\(/g

function isScannedPath(rel) {
  return SCAN_ROOTS.some((root) => rel.startsWith(`${root}/`)) && isProductTypeScriptPath(rel)
}

function collectDirectLinkOpenCounts(root = process.cwd()) {
  return countPerFile(
    readTrackedSourcesMatching(root, SCAN_ROOTS, ['shell.openUrl(', 'window.open('], isScannedPath),
    (source, file) => stripCommentsAndLiteralText(source, file).match(DIRECT_OPEN)?.length ?? 0
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'direct-link-open',
      baselinePath: BASELINE_PATH,
      header: HEADER,
      collect: collectDirectLinkOpenCounts,
      unit: 'direct system-browser open(s)',
      fix: [
        'Open web links with openAppHttpLink (src/renderer/src/lib/browser/navigation/app-http-link-open.ts).'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
