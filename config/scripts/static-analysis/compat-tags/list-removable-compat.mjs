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
import { countHostsBefore, isDue, isRefused, readCompatTags } from './compat-tags.mjs'

const PROTOCOL = 'src/shared/remote-runtime/protocol/protocol-version.ts'
const PHONE_PROTOCOL = 'mobile/src/transport/connection/protocol-version.ts'
const HOSTS_BEFORE = 'src/shared/older-versions/hosts-before.ts'
const SHIPPED = /Protocol (\d+) (?:shipped in|is accepted from) (v\d+\.\d+\.\d+)/g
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
  // git grep exits 1 when nothing matches; a killed git has no status.
  if (result.error || ![0, 1].includes(result.status)) {
    throw result.error ?? new Error(`git ${args[0]} failed: ${result.stderr || result.signal}`)
  }
  return result.stdout
}

function capabilitiesIn(root, release, capabilities) {
  const quoted = capabilities.map((capability) => `'${capability}'`)
  // The reader's own git settings may add line numbers, columns or colours.
  const plain = ['--no-line-number', '--no-column', '--no-color', '-hoF']
  const tag = `refs/tags/${release}`
  const args = ['grep', ...plain, '-f', '-', tag, '--', ...CAPABILITY_SOURCES]
  const found = new Set(git(root, args, quoted.join('\n')).split('\n'))
  return capabilities.filter((_, index) => found.has(quoted[index]))
}

/** The release from which the oldest protocol still in use is accepted by the desktop app, Orca Web and the CLI. */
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
    throw new Error(`Add "Protocol ${protocol} is accepted from <release>." to ${PROTOCOL}.`)
  }
  return { protocol, release: shipped.get(protocol) }
}

async function main(root, [requested]) {
  const constants = await loadConstants(root, PROTOCOL)
  const oldest = oldestAcceptedHost(root, constants, await loadConstants(root, PHONE_PROTOCOL))
  const release = requested ?? oldest.release
  if (!/^v\d+\.\d+\.\d+$/.test(release)) {
    throw new Error(`Give a stable release such as v1.4.200, not ${release}.`)
  }
  if (git(root, ['tag', '--list', release]).trim() !== release) {
    throw new Error(`No tag ${release} here. Fetch it: git fetch origin tag ${release} --no-tags`)
  }
  console.log(
    `The oldest host the desktop app, Orca Web and the CLI accept today is ${oldest.release} (protocol ${oldest.protocol}). Phones have their own limit: mobile/src/transport/web-bundle/mobile-web-bundle-compat.ts.${requested ? ` If it were ${requested}:` : ''}`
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

  const { HOSTS_BEFORE: hostsBefore } = await loadConstants(root, HOSTS_BEFORE)
  const branches = countHostsBefore(
    hostsBefore,
    readTrackedSourcesMatching(root, ['src', 'mobile'], ['HOSTS_BEFORE.'], isProductTypeScriptPath)
  )
  console.log(
    `\nFallbacks for hosts without an RPC method. Delete a due release from ${HOSTS_BEFORE}; the type checker lists its branches.`
  )
  for (const [before, count] of branches) {
    console.log(
      `  ${isRefused(before, release) ? 'due ' : '    '}${count} ${count === 1 ? 'branch waits' : 'branches wait'} for ${before}`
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
    `\n${due.length} of ${tags.length} COMPAT names are due: every condition found in their tags is met.\nRead each tag before you delete anything: pnpm compat:list <name>.`
  )
  for (const tag of [...due, ...tags.filter((other) => !due.includes(other))]) {
    console.log(
      `  ${due.includes(tag) ? 'due ' : '    '}${tag.name} (${tag.count}): ${[...tag.conditions].join(' | ') || 'no condition found'}`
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
