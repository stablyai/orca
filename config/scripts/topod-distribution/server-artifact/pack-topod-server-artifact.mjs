#!/usr/bin/env node
// Packs one target's qualified template slot, its pinned Node and a launcher into the server-only
// tarball `topo serve` runs from on hosts without the desktop app.
//   node pack-topod-server-artifact.mjs --template out/topod-template --target linux-x64-glibc [--out-dir out/topo-server]
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { c as createTar } from 'tar'
import {
  TOPOD_NODE_RUNTIME_DIR_PREFIX,
  TOPOD_RUNTIMES_DIRNAME,
  TOPOD_SERVER_ENTRY_FILENAME,
  TOPOD_TEMPLATE_MANIFEST_FILENAME,
  TOPOD_TEMPLATE_TARGETS_DIR,
  TOPOD_VERSION_FILENAME,
  TOPOD_CLI_ENTRY_FILENAME,
  isTopodExecutableArtifact,
  topodNodeRuntimeExecutable,
  topodTemplateCommonFilenames,
  topodTemplateTargetFilenames
} from '../../../../src/shared/remote-runtime/topod-distribution/topod-artifacts.ts'
import {
  topodStandaloneTemplateCommonFilenames,
  topodStandaloneTemplateTargetFilenames
} from '../../../../src/shared/remote-runtime/topod-distribution/topod-standalone-artifacts.ts'
import { TOPOD_LOCAL_SERVE_SELECTION_ENTRY } from '../../../../src/shared/remote-runtime/serve-supervisor/topod-local-serve-selection.ts'
import {
  NODE_RUNTIME_PIN,
  nodeRuntimeExecutablePath,
  nodeRuntimeReleaseUrl,
  pinnedNodeRuntimeAsset
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  ensurePinnedNodeExecutable,
  fetchPinnedFile,
  pinnedNodeCacheDir
} from '../prebuilds/pinned-node-downloads.mjs'
import { extract } from '../../node-runtime/archive-identity/update-node-runtime-pin.mjs'
import { computeTopodFullVersion } from '../server-bundle/topod-artifact-version.mjs'
import { assertNotDarkBuild } from '../../../dark-build-switches.cjs'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const SLOT_DIR = 'topod'
const LAUNCHER = 'bin/topo-ide'

/** Published name without the libc suffix: only glibc slots are published. */
export function topoServerArtifactName(target) {
  const match = /^(linux|darwin)-(x64|arm64)(?:-glibc)?$/.exec(target)
  if (!match) {
    throw new Error(
      `No server-only artifact for ${target}; use linux-x64-glibc or linux-arm64-glibc`
    )
  }
  return `topo-server-${match[1]}-${match[2]}`
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function copyVerified(source, destination, expectedSha256, executable) {
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  const actual = sha256(destination)
  if (actual !== expectedSha256) {
    throw new Error(`${source} hashed ${actual}; the template manifest expects ${expectedSha256}`)
  }
  if (executable) {
    chmodSync(destination, 0o755)
  }
}

/** Copies exactly the slot files the desktop deploys over SSH, each checked against the manifest. */
function stageSlot(templateDir, target, slotDir, expectedRuntime = null) {
  const manifest = JSON.parse(
    readFileSync(join(templateDir, TOPOD_TEMPLATE_MANIFEST_FILENAME), 'utf8')
  )
  const validNodeSchemas = new Set([3, 4, 5])
  if (manifest.schemaVersion === 6) {
    if (manifest.runtime !== 'standalone-bun') {
      throw new Error(
        `Invalid topod template manifest: schemaVersion 6 requires runtime "standalone-bun", got ${String(manifest.runtime)}`
      )
    }
  } else if (validNodeSchemas.has(manifest.schemaVersion)) {
    if (manifest.runtime !== undefined && manifest.runtime !== 'node') {
      throw new Error(
        `Invalid topod template manifest: schemaVersion ${String(manifest.schemaVersion)} requires runtime "node" or omitted, got ${String(manifest.runtime)}`
      )
    }
  } else {
    throw new Error(
      `Unsupported topod template manifest schemaVersion: ${String(manifest.schemaVersion)}`
    )
  }
  const standalone = manifest.schemaVersion === 6 && manifest.runtime === 'standalone-bun'
  if (expectedRuntime) {
    const actualRuntime = standalone ? 'standalone-bun' : 'node'
    if (actualRuntime !== expectedRuntime) {
      throw new Error(
        `Template runtime mismatch: expected ${String(expectedRuntime)}, got ${actualRuntime} (schemaVersion=${String(manifest.schemaVersion)})`
      )
    }
  }
  const targetManifest = manifest.targets?.[target]
  if (!targetManifest) {
    throw new Error(`${templateDir} has no ${target} slot`)
  }
  const mobileWebAssets = Object.keys(manifest.commonSha256).filter((name) =>
    name.startsWith('out/mobile-web/')
  )
  const common = standalone
    ? topodStandaloneTemplateCommonFilenames([])
    : topodTemplateCommonFilenames([])
  const commonFiles = [...new Set([...common, ...mobileWebAssets])]
  for (const filename of commonFiles) {
    const expected = manifest.commonSha256[filename]
    if (!expected) {
      throw new Error(`Template manifest omits ${filename}`)
    }
    copyVerified(
      join(templateDir, ...filename.split('/')),
      join(slotDir, ...filename.split('/')),
      expected,
      isTopodExecutableArtifact(filename)
    )
  }
  const targetFilenames = standalone
    ? topodStandaloneTemplateTargetFilenames(target)
    : topodTemplateTargetFilenames(target)
  for (const filename of targetFilenames) {
    const expected = targetManifest.files?.[filename]
    if (!expected) {
      throw new Error(`Template manifest omits ${target} ${filename}`)
    }
    copyVerified(
      join(templateDir, TOPOD_TEMPLATE_TARGETS_DIR, target, ...filename.split('/')),
      join(slotDir, ...filename.split('/')),
      expected,
      isTopodExecutableArtifact(filename)
    )
  }
  // Hashed like a desktop slot without the optional browser, which this tarball omits.
  const version = computeTopodFullVersion(slotDir, {
    target,
    agentBrowserFilename: null,
    standalone
  })
  writeFileSync(join(slotDir, TOPOD_VERSION_FILENAME), `${version}\n`)
  return { version, standalone }
}

// Why sh: it must run before any Node exists on the host. ELECTRON_RUN_AS_NODE=1 is how the packaged
// app's CLI runs, and the CLI strips it from the server's environment; the other two would point
// `serve` at a desktop app this install does not have.
function launcherScript(nodeRelativePath) {
  return `#!/bin/sh
# Topo server-only launcher: runs the bundled Topo CLI under the bundled Node.
set -e
self=$0
if command -v readlink >/dev/null 2>&1 && resolved=$(readlink -f -- "$self" 2>/dev/null); then
  self=$resolved
fi
root=$(CDPATH= cd -- "$(dirname -- "$self")/.." && pwd -P)
node="$root/${nodeRelativePath}"
unset TOPO_APP_EXECUTABLE TOPO_SERVE_RUNTIME
ELECTRON_RUN_AS_NODE=1
export ELECTRON_RUN_AS_NODE
exec "$node" "$root/${SLOT_DIR}/${TOPOD_CLI_ENTRY_FILENAME}" "$@"
`
}

function standaloneLauncherScript() {
  return `#!/bin/sh
# Topo server-only launcher: dispatches compiled-in CLI for AOT slots, or BUN_BE_BUN for legacy non-AOT slots.
set -e
self=$0
if command -v readlink >/dev/null 2>&1 && resolved=$(readlink -f -- "$self" 2>/dev/null); then
  self=$resolved
fi
root=$(CDPATH= cd -- "$(dirname -- "$self")/.." && pwd -P)
if [ -n "\${NODE_OPTIONS:-}" ] || [ -n "\${BUN_OPTIONS:-}" ]; then
  TOPO_OS_CA_POLICY_SET=1
  export TOPO_OS_CA_POLICY_SET
fi
unset TOPO_APP_EXECUTABLE TOPO_SERVE_RUNTIME BUN_OPTIONS BUN_BE_BUN NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE ELECTRON_RUN_AS_NODE
if [ -f "$root/${SLOT_DIR}/.aot" ] && [ "$(cat "$root/${SLOT_DIR}/.aot" 2>/dev/null)" = "1" ]; then
  exec "$root/${SLOT_DIR}/topod" --orca-internal-child cli "$@"
fi
BUN_BE_BUN=1
export BUN_BE_BUN
exec "$root/${SLOT_DIR}/topod" --config=/dev/null --no-env-file "$root/${SLOT_DIR}/${TOPOD_CLI_ENTRY_FILENAME}" "$@"
`
}

// The CLI asks `<app root>/out/main/<entry>.js` which server to run; here the answer is fixed.
function selectionEntryScript(standalone = false) {
  const selectionExpr = standalone
    ? `{ kind: 'topod', runtime: join(slot, 'topod'), entry: '', version }`
    : `{ kind: 'topod', runtime: process.execPath, entry: join(slot, ${JSON.stringify(TOPOD_SERVER_ENTRY_FILENAME)}), version }`
  return `'use strict'
// Answers \`topo serve\`'s runtime question for the server-only artifact (src/shared/topod-local-serve-selection.ts).
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const flag = process.argv.indexOf('--app-root')
const root = flag === -1 ? join(__dirname, '..', '..', '..') : process.argv[flag + 1]
const slot = join(root, ${JSON.stringify(SLOT_DIR)})
let selection
try {
  const version = readFileSync(join(slot, ${JSON.stringify(TOPOD_VERSION_FILENAME)}), 'utf8').trim()
  selection = ${selectionExpr}
} catch (error) {
  process.stderr.write('This Topo server install is incomplete; extract the release archive again.\\n')
  process.exit(1)
}
process.stdout.write('TOPO_SERVE_RUNTIME ' + JSON.stringify(selection) + '\\n')
`
}

/** Node's notice ships with its binary; it comes from the same hash-checked archive. */
async function copyNodeLicense(target, destination) {
  const asset = pinnedNodeRuntimeAsset(target)
  const cacheDir = pinnedNodeCacheDir()
  const archive = await fetchPinnedFile({
    url: nodeRuntimeReleaseUrl(asset.source, asset.archive),
    destination: join(cacheDir, asset.archive),
    sha256: asset.archiveSha256
  })
  const topLevel = nodeRuntimeExecutablePath(target, asset.archive).replace(/\/bin\/node$/, '')
  const extractDir = join(cacheDir, `license-${asset.archiveSha256.slice(0, 12)}`)
  extract(archive, extractDir, `${topLevel}/LICENSE`)
  copyFileSync(join(extractDir, topLevel, 'LICENSE'), destination)
}

function listEntries(dir, base = dir) {
  const entries = []
  for (const name of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  )) {
    const path = join(dir, name.name)
    entries.push(relative(base, path))
    if (name.isDirectory()) {
      entries.push(...listEntries(path, base))
    }
  }
  return entries
}

export async function packTopoServerArtifact({
  templateDir,
  target,
  outDir,
  expectedRuntime = null
}) {
  // A dark build's template must never ship as a server either.
  assertNotDarkBuild([templateDir])
  const name = topoServerArtifactName(target)
  const { version: appVersion } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const topDir = `topo-server-${appVersion}-${name.slice('topo-server-'.length)}`
  const stagingRoot = join(outDir, '.staging')
  const staging = join(stagingRoot, topDir)
  rmSync(stagingRoot, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })

  const { version: topodVersion, standalone } = stageSlot(
    templateDir,
    target,
    join(staging, SLOT_DIR),
    expectedRuntime
  )
  const launcher = join(staging, ...LAUNCHER.split('/'))
  mkdirSync(dirname(launcher), { recursive: true })
  if (standalone) {
    writeFileSync(launcher, standaloneLauncherScript(), { mode: 0o755 })
  } else {
    const runtimeAsset = pinnedNodeRuntimeAsset(target)
    const nodeRelativePath = [
      TOPOD_RUNTIMES_DIRNAME,
      `${TOPOD_NODE_RUNTIME_DIR_PREFIX}${runtimeAsset.executableSha256}`,
      topodNodeRuntimeExecutable(target)
    ].join('/')
    copyVerified(
      await ensurePinnedNodeExecutable({ target }),
      join(staging, ...nodeRelativePath.split('/')),
      runtimeAsset.executableSha256,
      true
    )
    writeFileSync(launcher, launcherScript(nodeRelativePath), { mode: 0o755 })
  }
  chmodSync(launcher, 0o755)
  const selectionEntry = join(staging, 'out', 'main', `${TOPOD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
  mkdirSync(dirname(selectionEntry), { recursive: true })
  writeFileSync(selectionEntry, selectionEntryScript(standalone))
  const runtimeLine = standalone ? 'runtime standalone-bun' : `node ${NODE_RUNTIME_PIN.version}`
  writeFileSync(
    join(staging, 'VERSION'),
    `topo ${appVersion}\ntopod ${topodVersion}\n${runtimeLine}\ntarget ${target}\n`
  )
  copyFileSync(join(root, 'LICENSE'), join(staging, 'LICENSE'))
  if (!standalone) {
    await copyNodeLicense(target, join(staging, TOPOD_RUNTIMES_DIRNAME, 'NODE-LICENSE'))
  }

  const archive = join(outDir, `${name}.tar.gz`)
  rmSync(archive, { force: true })
  await createTar(
    {
      file: archive,
      cwd: stagingRoot,
      gzip: { level: 9 },
      portable: true,
      noDirRecurse: true,
      // Fixed mtime: rebuilding the same tag yields the same bytes.
      mtime: new Date(Number(process.env.SOURCE_DATE_EPOCH ?? 0) * 1000)
    },
    [topDir, ...listEntries(staging).map((entry) => `${topDir}/${entry}`)]
  )
  rmSync(stagingRoot, { recursive: true, force: true })
  const digest = sha256(archive)
  writeFileSync(`${archive}.sha256`, `${digest}  ${name}.tar.gz\n`)
  return { archive, sha256: digest, topDir, topodVersion }
}

function argument(argv, name) {
  const index = argv.indexOf(name)
  return index === -1 ? null : (argv[index + 1] ?? null)
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const templateDir = argument(process.argv, '--template')
  const target = argument(process.argv, '--target')
  if (!templateDir || !target) {
    throw new Error(
      'Usage: pack-topod-server-artifact.mjs --template <dir> --target <target> [--out-dir <dir>]'
    )
  }
  const expectedRuntime = argument(process.argv, '--expected-runtime')
  if (expectedRuntime && expectedRuntime !== 'standalone-bun' && expectedRuntime !== 'node') {
    throw new Error(`--expected-runtime must be "standalone-bun" or "node", got ${expectedRuntime}`)
  }
  const result = await packTopoServerArtifact({
    templateDir: resolve(templateDir),
    target,
    outDir: resolve(argument(process.argv, '--out-dir') ?? join(root, 'out', 'topo-server')),
    expectedRuntime
  })
  process.stdout.write(`${JSON.stringify(result)}\n`)
}
