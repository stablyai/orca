import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeUpstreamFiles } from './merge-upstream-files.mjs'
import { checkOutUpstream, PACKAGE_DIR, readUpstream } from './upstream-checkout.mjs'

const commit = process.argv[2]
if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
  console.error('Usage: pnpm --filter @xterm/xterm merge-upstream <full upstream commit>')
  process.exit(1)
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'orca-xterm-merge-')))
try {
  const upstream = readUpstream()
  const { base, theirs } = await checkOutUpstream(work, upstream.repository, {
    base: upstream.commit,
    theirs: commit
  })
  const report = await mergeUpstreamFiles({
    ours: PACKAGE_DIR,
    base,
    theirs,
    paths: upstream.paths
  })
  writeFileSync(
    join(PACKAGE_DIR, 'upstream.json'),
    `${JSON.stringify({ ...upstream, commit }, null, 2)}\n`
  )
  for (const [kind, files] of Object.entries(report)) {
    console.log([`${kind}: ${files.length}`, ...files].join('\n  '))
  }
  if (report.conflicts.length > 0) {
    process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
