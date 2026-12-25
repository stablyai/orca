import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { buildBundles } from './build-bundles.mjs'
import { checkOutUpstream, PACKAGE_DIR, readUpstream } from './upstream-checkout.mjs'
import { BUNDLE_FILES } from './xterm-bundles.mjs'

/** The published bundles end with a link to source maps that Orca does not build. */
function withoutSourceMapLink(source) {
  return source.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]+(\r?\n)?$/, (_, end = '') => end)
}

/** `headless/lib-headless/x.js` belongs to the package rooted at `headless`. */
function owningPackage(file) {
  const directory = dirname(dirname(file))
  return JSON.parse(readFileSync(join(PACKAGE_DIR, directory, 'package.json'), 'utf8'))
}

async function downloadPublished(directory, { name, version }) {
  const target = join(directory, name.replace('/', '-'))
  if (existsSync(target)) {
    return target
  }
  mkdirSync(target, { recursive: true })
  const url = `https://registry.npmjs.org/${name}/-/${name.split('/')[1]}-${version}.tgz`
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`${url}: ${response.status}`)
  }
  writeFileSync(join(target, 'package.tgz'), Buffer.from(await response.arrayBuffer()))
  const result = await runProcess({
    program: 'tar',
    args: ['xzf', 'package.tgz', '--strip-components=1'],
    cwd: target,
    timeoutMs: 60_000
  })
  if (result.code !== 0) {
    throw new Error(`Could not unpack ${name}@${version}:\n${result.stderr}`)
  }
  return target
}

/**
 * Builds untouched upstream source with Orca's tools and compares it with what upstream published.
 * A TypeScript, webpack, terser or esbuild update that changes the bundles fails here.
 */
async function checkUpstreamBuild(work) {
  const { repository, commit } = readUpstream()
  const { upstream } = await checkOutUpstream(work, repository, { upstream: commit })
  const { version } = owningPackage('lib/xterm.js')
  const stages = await buildBundles({
    sourceRoot: upstream,
    stagingRoot: join(work, 'stage'),
    usePatches: false,
    version
  })
  const different = []
  for (const file of BUNDLE_FILES) {
    const manifest = owningPackage(file)
    const published = await downloadPublished(join(work, 'published'), manifest)
    const publishedCommit = JSON.parse(readFileSync(join(published, 'package.json'), 'utf8')).commit
    if (publishedCommit !== commit) {
      throw new Error(
        `${manifest.name}@${manifest.version} was published from ${publishedCommit}, not ${commit}`
      )
    }
    const stage = Object.values(stages).find((directory) => existsSync(join(directory, file)))
    const packaged = file.split('/').slice(-2).join('/')
    const expected = withoutSourceMapLink(readFileSync(join(published, packaged), 'utf8'))
    if (withoutSourceMapLink(readFileSync(join(stage, file), 'utf8')) !== expected) {
      different.push(file)
    }
  }
  if (different.length > 0) {
    throw new Error(
      `Orca's tools no longer reproduce xterm's published bundles:\n  ${different.join('\n  ')}`
    )
  }
  console.log(
    `${BUNDLE_FILES.length} bundles match what xterm published from ${commit.slice(0, 12)}`
  )
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'orca-xterm-check-')))
try {
  await checkUpstreamBuild(work)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}
