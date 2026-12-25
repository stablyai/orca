import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { ExtractedOrcadRelease } from '../orcad-release-archive'

export const cliCacheStates = [
  'legacy',
  'legacy-invalid-json',
  'legacy-with-main',
  'two',
  'two-with-mcp',
  'two-missing-main',
  'intact',
  'invalid-json',
  'strip-all',
  'replace-all',
  'strip-both',
  'replace-both',
  ...['entry', 'main', 'mcp'].flatMap((file) =>
    ['missing', 'empty', 'changed', 'strip', 'strip-missing', 'replace'].map(
      (action) => `${action}-${file}`
    )
  )
]

function sha(content: string) {
  return createHash('sha256').update(content).digest('hex')
}

export async function withSplitCli(
  build: ExtractedOrcadRelease,
  state: string
): Promise<ExtractedOrcadRelease> {
  if (state.startsWith('legacy')) {
    return build
  }
  const entry = 'module.exports = 0'
  const main = 'module.exports = 1'
  const mcp = 'module.exports = 2'
  const two = state.startsWith('two')
  const pkg = {
    cliEntrySha256: two ? undefined : sha(entry),
    cliMainSha256: sha(main),
    cliMcpSha256: two ? undefined : sha(mcp)
  }
  await writeFile(join(build.orcadDir, 'out/package.json'), JSON.stringify(pkg))
  await writeFile(join(build.orcadDir, 'out/cli/cli-main.js'), main)
  if (!two) {
    await writeFile(join(build.orcadDir, 'out/cli/index.js'), entry)
    await writeFile(join(build.orcadDir, 'out/cli/cli-mcp.js'), mcp)
  }
  return build
}

export async function prepareCachedCli(dir: string, state: string) {
  const entry = join(dir, 'out/cli/index.js')
  const main = join(dir, 'out/cli/cli-main.js')
  const mcp = join(dir, 'out/cli/cli-mcp.js')
  const sentinel = join(dir, 'out/cli/sentinel')
  const pkg = join(dir, 'out/package.json')
  const original = await readFile(pkg, 'utf8')
  await writeFile(sentinel, 'cached')
  const metadata: Record<string, string> = JSON.parse(original)
  for (const [name, file, key] of [
    ['entry', entry, 'cliEntrySha256'],
    ['main', main, 'cliMainSha256'],
    ['mcp', mcp, 'cliMcpSha256']
  ] as const) {
    if (
      !state.endsWith(`-${name}`) &&
      !state.endsWith('-all') &&
      !(name !== 'entry' && state.endsWith('-both'))
    ) {
      continue
    }
    if (state.startsWith('strip')) {
      delete metadata[key]
    }
    if (state.includes('missing')) {
      await rm(file)
    }
    if (state.startsWith('empty')) {
      await writeFile(file, '')
    }
    if (state.startsWith('replace') || state.includes('with-') || state.startsWith('changed')) {
      const changed = 'module.exports = 9'
      await writeFile(file, changed)
      if (!state.startsWith('changed')) {
        metadata[key] = sha(changed)
      }
    }
  }
  await writeFile(pkg, state.endsWith('invalid-json') ? '{' : JSON.stringify(metadata))
  return { entry, main, mcp, sentinel, pkg, original }
}

export const DAEMON_SOURCE = `
const net = require('node:net')
const server = net.createServer((socket) => socket.on('error', () => {}))
server.listen(process.argv[process.argv.indexOf('--socket') + 1], () => process.stdout.write('ready'))
`

const NODE_VERSION = '24.99.1'

/** A release as the verified archive step hands it over, with a stand-in runtime that answers the preflight. */
export async function extractedRelease(
  profile: { remoteRoot: string },
  fullVersion: string,
  preflightBody: string
): Promise<ExtractedOrcadRelease> {
  const stagingDir = await mkdtemp(join(profile.remoteRoot, '.staging-'))
  const orcadDir = join(stagingDir, 'orca-server', 'orcad')
  const node = join(stagingDir, 'node')
  const script = `#!/bin/sh\n# ${fullVersion}\nif [ "$2" != --orcad-profile-state-preflight ]; then echo v${NODE_VERSION}; exit 0; fi\n${preflightBody}\n`
  await writeFile(node, script, { mode: 0o755 })
  const nodeSha256 = createHash('sha256').update(script).digest('hex')
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await mkdir(dirname(join(orcadDir, artifact)), { recursive: true })
    await writeFile(join(orcadDir, artifact), artifact === 'daemon-entry.js' ? DAEMON_SOURCE : '')
  }
  await writeFile(join(orcadDir, 'out', 'package.json'), '{}')
  await writeFile(join(orcadDir, '.version'), fullVersion)
  await writeFile(join(orcadDir, '.runtime-node'), `${nodeSha256}\n`)
  return {
    runtime: 'node',
    stagingDir,
    topDir: join(stagingDir, 'orca-server'),
    orcadDir,
    appVersion: '1.4.301',
    fullVersion,
    nodeVersion: NODE_VERSION,
    nodeSha256,
    bundledNodeExecutablePath: node
  }
}

/** What a candidate prints; `commit` is the declaration a build makes only if it waits for its cutover's commit. */
export const answer = (
  fullVersion: string,
  commit = '"candidateCommit":{"supervisorIpc":"1","heldIngress":true},'
): string =>
  `printf '{"type":"orca_profile_state_ready","nonce":"%s","runtime":"node","runtimeVersion":"${NODE_VERSION}","artifactVersion":"${fullVersion}","sqliteVersion":"3.0.0","revision":1,${commit}"liveDaemonProtocols":[9001],"daemonProtocol":{"protocolVersion":9001,"previousProtocolVersions":[]}}\\n' "$3"`
