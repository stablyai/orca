import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { listOrcaChanges, mergeUpstreamFiles } from './merge-upstream-files.mjs'
import {
  checkOutUpstream,
  listNewCommits,
  PACKAGE_DIR,
  readUpstream
} from './upstream-checkout.mjs'
import { newestRelease } from './upstream-releases.mjs'

const USAGE = `Usage: pnpm xterm upstream [--diff] [<commit>]
Compares Orca's xterm with upstream's newest npm release, or with <commit>. Changes nothing.
  --diff  print Orca's own changes as a patch`

const args = process.argv.slice(2)
const showDiff = args.includes('--diff')
const [requested, ...rest] = args.filter((arg) => arg !== '--diff')
if (rest.length > 0 || (requested && !/^[0-9a-f]{40}$/.test(requested))) {
  console.error(USAGE)
  process.exit(requested === '--help' ? 0 : 1)
}

function print(title, lines) {
  console.log([`\n${title}`, ...lines].join('\n  '))
}

/** `git diff --no-index` exits 1 when the files differ. */
async function diff(base, file, flags) {
  const side = (root) => (existsSync(join(root, file)) ? join(root, file) : '/dev/null')
  const { code, stdout, stderr } = await runProcess({
    program: 'git',
    args: ['diff', '--no-index', ...flags, side(base), side(PACKAGE_DIR)],
    timeoutMs: 60_000,
    maxOutputBytes: 64 * 1024 * 1024
  })
  if (code !== 0 && code !== 1) {
    throw new Error(`git diff failed for ${file}:\n${stderr}`)
  }
  return stdout.replaceAll(base, '').replaceAll(PACKAGE_DIR, '')
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'orca-xterm-status-')))
try {
  const { repository, commit: from, paths } = readUpstream()
  if (showDiff) {
    const { base } = await checkOutUpstream(work, repository, { base: from })
    for (const file of listOrcaChanges({ ours: PACKAGE_DIR, base, paths })) {
      process.stdout.write(await diff(base, file, []))
    }
  } else {
    const release = requested ? { commit: requested } : await newestRelease()
    const to = release.commit
    console.log(`Orca's copy is based on ${from}`)
    console.log(`Comparing with ${to}${release.version ? `, released as ${release.version}` : ''}`)
    const { base, theirs } = await checkOutUpstream(work, repository, { base: from, theirs: to })
    if (to === from) {
      console.log('Up to date.')
    } else {
      const commits = await listNewCommits(work, repository, { from, to })
      const kinds = await mergeUpstreamFiles({
        ours: PACKAGE_DIR,
        base,
        theirs,
        paths,
        write: false
      })
      print(`${commits.length} new upstream commits:`, commits)
      const summary = ['added', 'updated', 'merged', 'removed'].map(
        (kind) => `${kinds[kind].length} ${kind}`
      )
      print('Merging would change:', summary)
      print(`${kinds.conflicts.length} conflicts to resolve by hand:`, kinds.conflicts)
    }
    const changes = await Promise.all(
      listOrcaChanges({ ours: PACKAGE_DIR, base, paths }).map(async (file) => {
        const [added, removed] = (await diff(base, file, ['--numstat'])).split('\t')
        return `+${added} -${removed}\t${file}`
      })
    )
    print(`${changes.length} files Orca changes:`, changes)
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
