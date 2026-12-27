// Prints which code for older versions could be deleted today, or if hosts before a given release were refused.
// Usage: pnpm compat:removable [release]   (e.g. pnpm compat:removable v1.4.200)
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import {
  isProductTypeScriptPath,
  readTrackedSourcesMatching
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { readCompatTags } from './compat-tags.mjs'

const PROTOCOL = 'src/shared/remote-runtime/protocol/protocol-version.ts'
const PHONE_PROTOCOL = 'mobile/src/transport/connection/protocol-version.ts'
const SHIPPED = /Protocol (\d+) shipped in (v\d+\.\d+\.\d+)/g
// An RPC method may share its name with a capability, so files that list methods are left out.
const CAPABILITY_SOURCES = ['src/shared', ':!src/shared/rpc-contract', ':!*.test.ts']

async function loadConstants(root, file) {
  const bundle = await rolldown({
    input: path.join(root, file),
    treeshake: { moduleSideEffects: false },
    // Expo's base config, which the mobile one extends, is not installed at the root.
    tsconfig: false
  })
  const { output } = await bundle.generate({ format: 'esm' })
  return import(`data:text/javascript,${encodeURIComponent(output[0].code)}`)
}

function git(root, args, input) {
  const result = spawnSync('git', args, {
    cwd: root,
    input,
    encoding: 'utf8',
    maxBuffer: 1 << 28
  })
  // git grep exits 1 when nothing matches.
  if (result.error || result.status > 1) {
    throw result.error ?? new Error(result.stderr)
  }
  return result.stdout
}

function capabilitiesIn(root, release, capabilities) {
  const quoted = capabilities.map((capability) => `'${capability}'`)
  const args = ['grep', '-hoF', '-f', '-', `refs/tags/${release}`, '--', ...CAPABILITY_SOURCES]
  const found = new Set(git(root, args, quoted.join('\n')).split('\n'))
  return capabilities.filter((_, index) => found.has(quoted[index]))
}

/** The first release of the oldest protocol that both the desktop and phones still accept from a host. */
function oldestAcceptedHost(root, constants, phoneConstants) {
  const protocol = Math.min(
    constants.MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    phoneConstants.MIN_COMPATIBLE_DESKTOP_VERSION
  )
  const shipped = new Map(
    [...readFileSync(path.join(root, PROTOCOL), 'utf8').matchAll(SHIPPED)].map(
      ([, number, release]) => [Number(number), release]
    )
  )
  if (!shipped.has(protocol)) {
    throw new Error(`Add "Protocol ${protocol} shipped in <release>." to ${PROTOCOL}.`)
  }
  return { protocol, release: shipped.get(protocol) }
}

const releaseOrder = new Intl.Collator('en', { numeric: true })

function isDue({ notes, condition = '' }, release, today) {
  const date = /\d{4}-\d{2}-\d{2}/.exec(condition)?.[0]
  const hosts = notes.map((note) => /hosts before (v\d+\.\d+\.\d+)/i.exec(note)?.[1]).find(Boolean)
  return (
    (date !== undefined && date <= today) ||
    (hosts !== undefined && releaseOrder.compare(hosts, release) <= 0)
  )
}

async function main(root, [requested]) {
  const constants = await loadConstants(root, PROTOCOL)
  const oldest = oldestAcceptedHost(root, constants, await loadConstants(root, PHONE_PROTOCOL))
  const release = requested ?? oldest.release
  if (git(root, ['tag', '--list', release]).trim() !== release) {
    throw new Error(
      `No tag ${release} here. Fetch it: git fetch --depth 1 origin tag ${release} --no-tags`
    )
  }
  console.log(
    `The oldest host accepted today is ${oldest.release} (protocol ${oldest.protocol}).${requested ? ` If it were ${requested}:` : ''}`
  )

  const all = [...constants.RUNTIME_CAPABILITIES]
  const everywhere = capabilitiesIn(root, release, all)
  console.log(
    `\n${everywhere.length} of ${all.length} host capabilities already existed in ${release}.`
  )
  if (everywhere.length > 0) {
    console.log(
      `Code for hosts without them can go, except where advertised-runtime-capabilities.ts can still withhold one.\nKeep publishing them: older clients look for them.\n  ${everywhere.join('\n  ')}`
    )
  }

  const sources = readTrackedSourcesMatching(
    root,
    ['src', 'mobile', 'cloud'],
    ['COMPAT('],
    isProductTypeScriptPath
  )
  const tags = [...readCompatTags(sources).values()]
  const today = new Date().toISOString().slice(0, 10)
  const due = tags.filter((tag) => isDue(tag, release, today))
  console.log(
    `\n${due.length} of ${tags.length} COMPAT names are due. Find one with pnpm compat:list <name>.`
  )
  for (const tag of [...due, ...tags.filter((other) => !due.includes(other))]) {
    console.log(
      `  ${due.includes(tag) ? 'due ' : '    '}${tag.name} (${tag.count}): ${tag.condition ?? 'no condition stated'}`
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.cwd(), process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
