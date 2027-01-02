import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { runCountRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'
import { resolveOxlintInvocation } from '../../../tool-invocation/oxlint-cli-invocation.mjs'

// cloud/.oxlintrc.json turns max-lines off, so this applies the root config's caps there, less the baseline.

/** Code lines of each cloud file over its cap. */
function collectOversizedFiles(root) {
  const { command, prefixArgs } = resolveOxlintInvocation(root)
  const args = [
    '--config',
    '.oxlintrc.json',
    '--disable-nested-config',
    '--format',
    'json',
    'cloud'
  ]
  // Exits 1 whenever it finds anything, so only unreadable output is a failure.
  const { stdout, error } = spawnSync(command, [...prefixArgs, ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  })
  if (error) {
    throw error
  }
  return new Map(
    JSON.parse(stdout)
      .diagnostics.filter(({ code }) => code === 'eslint(max-lines)')
      .map(({ filename, message }) => [
        filename.replaceAll('\\', '/'),
        Number(/too many lines \((\d+)\)/.exec(message)[1])
      ])
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'cloud-file-size',
      baselinePath: 'config/cloud-file-size-baseline.txt',
      pruneCommand: 'pnpm check:ratchets cloud-file-size --prune',
      header: [
        '# Cloud files over the size cap, with their code lines (not blank, not comment).',
        '# This is a RATCHET: sizes may only go DOWN. Split the file instead of raising one.',
        '# Prune after a fix: pnpm check:ratchets cloud-file-size --prune'
      ],
      collect: collectOversizedFiles,
      unit: 'code lines',
      fix: [
        'A cloud file may hold 500 code lines (.mjs 600, tests 800), and one listed above may not grow.',
        'Split it, or move what you add into a new file.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
