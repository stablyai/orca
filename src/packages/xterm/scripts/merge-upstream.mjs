import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeUpstreamFiles } from './merge-upstream-files.mjs'
import { checkOutUpstream, git, PACKAGE_DIR, readUpstream } from './upstream-checkout.mjs'
import { findReleases, newestRelease, updateVersions } from './upstream-releases.mjs'

const [requested, ...rest] = process.argv.slice(2)
if (rest.length > 0 || (requested && !/^[0-9a-f]{40}$/.test(requested))) {
  console.error(`Usage: pnpm xterm merge-upstream [<full commit>]
Merges upstream's newest npm release, or <commit>, into Orca's copy. \`pnpm xterm upstream\` previews it.`)
  process.exit(1)
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'orca-xterm-merge-')))
try {
  if (await git(['status', '--porcelain', '--', '.'], PACKAGE_DIR)) {
    throw new Error('Commit your changes in src/packages/xterm first, so the merge can be undone.')
  }
  const upstream = readUpstream()
  const commit = requested ?? (await newestRelease()).commit
  if (commit === upstream.commit) {
    console.log(`Already based on ${commit}`)
  } else {
    const { base, theirs } = await checkOutUpstream(work, upstream.repository, {
      base: upstream.commit,
      theirs: commit
    })
    const releases = await findReleases(PACKAGE_DIR, commit)
    const { paths } = upstream
    const report = await mergeUpstreamFiles({ ours: PACKAGE_DIR, base, theirs, paths })
    writeFileSync(
      join(PACKAGE_DIR, 'upstream.json'),
      `${JSON.stringify({ ...upstream, commit }, null, 2)}\n`
    )
    for (const [kind, files] of Object.entries(report)) {
      console.log([`${kind}: ${files.length}`, ...files].join('\n  '))
    }
    const unreleased = updateVersions(releases)
    if (unreleased.length > 0) {
      console.log(`No npm release from ${commit}, version unchanged: ${unreleased.join(', ')}`)
    }
    console.log(
      `${report.conflicts.length > 0 ? 'Resolve the conflicts, then' : 'Next,'} run: pnpm install && pnpm xterm check:upstream-build && pnpm xterm test`
    )
    process.exitCode = report.conflicts.length > 0 ? 1 : 0
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
