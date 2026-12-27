import { resolveBuildSourceCommit } from '../../build-identity/build-source-commit.mjs'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { verifyProductionTestSeamsInTarget } from '../../desktop-build/output-contracts/verify-production-test-seams.mjs'

const root = join(import.meta.dirname, '../../..', '..')
const require = createRequire(import.meta.url)
// require avoids MODULE_TYPELESS_PACKAGE_JSON from ESM-importing TS under typeless package.json.
const {
  ORCAD_BOOT_FILENAME,
  ORCAD_BUNDLED_LAUNCHER_ENV,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_CLI_ENTRY_FILENAME,
  ORCAD_CLI_MAIN_FILENAME,
  ORCAD_CLI_MCP_FILENAME,
  ORCAD_CLI_PACKAGE_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_VERSION_FILENAME,
  orcadNodeRuntimeRelativePath
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const {
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_COMPAT_ASSETS,
  NODE_RUNTIME_PIN
} = require('../../../../src/shared/node-runtime/node-runtime-pin.ts')
const {
  ORCAD_EXIT_CONFIGURATION
} = require('../../../../src/main/orcad/serve-startup/orcad-configuration-exit.ts')
const { darkBuildDefines } = require('../../../dark-build-switches.cjs')

export const ORCAD_ENTRY_POINT = 'src/main/orcad/main.ts'
export const ORCAD_LAUNCHER_ENTRY_POINT = 'src/main/orcad/launcher.cjs'
export const ORCAD_BOOT_ENTRY_POINT = 'src/main/orcad/boot.ts'
const ORCAD_SERVER_NODE_MAJOR = 24
export const ORCAD_SERVER_BUILD_TARGET = `node${ORCAD_SERVER_NODE_MAJOR}`
export const ORCAD_CHILD_ENTRY_POINTS = {
  environmentStore:
    'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts',
  watcher: 'src/main/filesystem/watcher-process/parcel-watcher-process-entry.ts',
  daemon: 'src/main/daemon/daemon-entry.ts',
  daemonRelay: 'src/main/daemon/daemon-relay-entry.ts',
  writer: 'src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts',
  backup: 'src/main/persistence/profile-state/backup/profile-state-backup-worker-entry.ts',
  sessionSearch: 'src/main/ai-vault-search/worker/session-search-worker-entry.ts',
  foreignSqliteReader: 'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts',
  journalSql: 'src/main/native-chat/agent-session-journal/journal-sql-worker-entry.ts',
  journalSqlReader: 'src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts',
  agentIdentityWorker: 'src/main/agent-hooks/identity/agent-identity-worker-entry.ts',
  botsDbWorker: 'src/main/bots/db-worker/bots-db-worker-entry.ts',
  orchestrationReader:
    'src/main/runtime/orchestration/db/reader-worker/orchestration-reader-entry.ts',
  pageMetadataWorker: 'src/main/network/page-metadata/page-metadata-worker-entry.ts',
  portScanCommandWorker: 'src/main/ports/port-scan-command-worker-entry.ts',
  commandPathDirectoryWorker: 'src/main/command-path/command-path-directory-worker-entry.ts',
  sessionScanner: 'src/main/ai-vault/scan-service/session-scanner-service-entry.ts',
  wslTranscriptFs:
    'src/main/native-chat/transcript-filesystem/process/wsl-transcript-fs-process-entry.ts',
  workerThreadChildProcess:
    'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts',
  speechMigration: 'src/main/speech/speech-migration-worker-entry.ts',
  claudeProfileSetup:
    'src/main/claude-accounts/profiles/setup/claude-profile-setup-worker-entry.ts',
  codexHistoryDiskUsage:
    'src/main/codex/history/disk-usage/codex-history-disk-usage-worker-entry.ts',
  codexAccountCopies: 'src/main/codex/history/shared-store/codex-account-copies-worker-entry.ts',
  githubCacheWriter:
    'src/main/persistence/loading-store/github-cache/github-cache-writer-worker-entry.ts',
  codexRolloutHistoryReferences:
    'src/main/codex/history/cleanup/codex-rollout-history-references-worker-entry.ts',
  codexProjectTrust: 'src/main/codex/trust/project-trust/codex-project-trust-worker-entry.ts',
  claudeConversationFork: 'src/main/claude/transcripts/claude-conversation-fork-worker-entry.ts',
  usageScanWorker: 'src/main/usage/scan-worker/usage-scan-worker-entry.ts',
  workspaceSpaceScanWorker:
    'src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.ts',
  sttWorker: 'src/main/speech/stt-worker.ts',
  computerSidecar: 'src/main/computer/computer-sidecar.ts',
  googlePdfText: 'src/main/google/google-pdf-text-worker-entry.ts',
  cookieSourceSites:
    'src/main/browser/cookies/sources/source-sites/browser-cookie-source-sites-worker-entry.ts'
}

/** Each child ships flat beside orcad.js under its source basename; the runtime resolvers look there. */
export function orcadChildOutputFilename(entryPoint) {
  return basename(entryPoint).replace(/\.ts$/, '.js')
}

export const ORCAD_EXTERNAL_MODULES = ['electron', 'node-pty', '@parcel/watcher', 'fsevents']

// Bundled ESM resolves from the deployed bundle, like CommonJS __filename.
// Shipped orcad builds always fold e2e-only paths away; E2E builds pass ORCA_E2E_BUILD=1 without a release identity.
const ORCAD_BUILD_MODE =
  process.env.ORCA_E2E_BUILD === '1' && !process.env.ORCA_BUILD_IDENTITY ? 'e2e' : 'production'

export const ORCAD_PRODUCTION_DEFINES = {
  'import.meta.env.MODE': JSON.stringify(ORCAD_BUILD_MODE),
  // Slot-only natives (the registry binding) fail closed instead of searching parent node_modules.
  'process.env.ORCA_ORCAD_SLOT_BUNDLE': JSON.stringify('1'),
  // Define every dark switch explicitly so shipped orcad builds fold dark-switch branches to false.
  ...darkBuildDefines()
}

export const ORCAD_COMMONJS_MODULE_OPTIONS = {
  banner: {
    js: 'var __orcadModuleUrl = require("node:url").pathToFileURL(__filename).href;'
  },
  define: {
    'import.meta.url': '__orcadModuleUrl',
    ...ORCAD_PRODUCTION_DEFINES
  },
  logOverride: { 'empty-import-meta': 'error' }
}

// Native binaries are staged separately from every JavaScript entry.
export const externalNativeAddons = {
  name: 'external-native-addons',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\.node$/ }, (args) => ({ path: args.path, external: true }))
  }
}

// The UMD build's relative dynamic requires cannot be bundled.
const jsoncParserEsm = {
  name: 'jsonc-parser-esm',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^jsonc-parser$/ }, () => ({
      path: join(root, 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js')
    }))
  }
}

// esbuild preserves regex literals, including the SDK's superscript Windows device-name digits.
const claudeSdkAsciiDeviceNames = {
  name: 'claude-sdk-ascii-device-names',
  setup(pluginBuild) {
    pluginBuild.onLoad(
      { filter: /[\\/]@anthropic-ai[\\/]claude-agent-sdk[\\/]sdk\.mjs$/ },
      async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const regex = '/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i'
        if (!source.includes(regex)) {
          throw new Error(`${path} no longer contains ${regex}; update claudeSdkAsciiDeviceNames`)
        }
        return {
          contents: source.replace(regex, regex.replaceAll('¹²³', '\\u00b9\\u00b2\\u00b3')),
          resolveDir: dirname(path)
        }
      }
    )
  }
}

// undici's runtime feature table lazily probes node:sqlite for its unused cache store.
const undiciDisableNodeSqliteProbe = {
  name: 'undici-disable-node-sqlite-probe',
  setup(pluginBuild) {
    pluginBuild.onLoad(
      { filter: /[\\/]undici[\\/]lib[\\/]util[\\/]runtime-features\.js$/ },
      async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const probe = "'node:sqlite': () => require('node:sqlite')"
        if (!source.includes(probe)) {
          throw new Error(
            `${path} no longer contains ${probe}; update undiciDisableNodeSqliteProbe`
          )
        }
        return {
          contents: source.replace(
            probe,
            "'node:sqlite': () => { const err = new Error('disabled'); err.code = 'ERR_UNKNOWN_BUILTIN_MODULE'; throw err }"
          ),
          resolveDir: dirname(path)
        }
      }
    )
  }
}

// Every orcad bundle (server, children, CLI) must share these, or one ships a UMD build that cannot load (#33592).
export const ORCAD_BUNDLE_PLUGINS = [
  jsoncParserEsm,
  externalNativeAddons,
  claudeSdkAsciiDeviceNames,
  undiciDisableNodeSqliteProbe
]

// One non-ASCII character makes V8 store the ~11MB bundle as ~21MB two-byte text; esbuild escapes strings but leaves regex/tagged-template literals.
export function findNonAsciiSource(source) {
  let index = 0
  while (index < source.length && source.charCodeAt(index) < 0x80) {
    index++
  }
  if (index === source.length) {
    return null
  }
  const line = source.slice(0, index).split('\n').length
  return { offset: index, line, excerpt: source.slice(Math.max(0, index - 60), index + 20) }
}

const LEGAL_COMMENT_TAIL = '\n/*! Bundled license information:'

/** Escapes the license text esbuild gathers at the end; it is a comment, so no value changes. */
export function escapeLegalCommentTail(source) {
  const start = source.lastIndexOf(LEGAL_COMMENT_TAIL)
  if (start === -1) {
    return source
  }
  let tail = ''
  for (const char of source.slice(start)) {
    const code = char.codePointAt(0)
    tail += code < 0x80 ? char : `\\u{${code.toString(16)}}`
  }
  return source.slice(0, start) + tail
}

/** The module holding `offset` in an unminified build, read from esbuild's `// path` markers. */
export function moduleAtOffset(source, offset) {
  let found = null
  for (const match of source.matchAll(/\n {0,2}\/\/ ((?:src|node_modules|\.\.)\/[^\n]+)\n/g)) {
    if (match.index > offset) {
      break
    }
    found = match[1]
  }
  return found
}

async function nonAsciiModule(outfile) {
  const unminified = `${outfile}.unminified.js`
  try {
    await buildOrcadEntryBundle(unminified, false)
    const source = readFileSync(unminified, 'utf8')
    const nonAscii = findNonAsciiSource(source)
    return nonAscii ? moduleAtOffset(source, nonAscii.offset) : null
  } finally {
    rmSync(unminified, { force: true })
  }
}

export async function buildOrcadEntry(outfile) {
  const result = await buildOrcadEntryBundle(outfile, true)
  const source = escapeLegalCommentTail(readFileSync(outfile, 'utf8'))
  writeFileSync(outfile, source)
  const nonAscii = findNonAsciiSource(source)
  if (nonAscii) {
    const module = await nonAsciiModule(outfile)
    throw new Error(
      `orcad server bundle has a non-ASCII character at offset ${nonAscii.offset} ` +
        `(line ${nonAscii.line}${module ? `, from ${module}` : ''}): ...${nonAscii.excerpt}... ` +
        'Write it as a \\uXXXX escape in the source regex or String.raw template.'
    )
  }
  if (ORCAD_BUILD_MODE === 'production') {
    verifyProductionTestSeamsInTarget(outfile, 'orcad server bundle')
  }
  return result
}

function buildOrcadEntryBundle(outfile, minify) {
  return build({
    ...ORCAD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, ORCAD_ENTRY_POINT)],
    bundle: true,
    platform: 'node',
    target: ORCAD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile,
    external: ORCAD_EXTERNAL_MODULES,
    plugins: ORCAD_BUNDLE_PLUGINS,
    metafile: true,
    minify,
    // Licenses stay in the bundle as a trailing comment, which `escapeLegalCommentTail` keeps ASCII.
    legalComments: 'eof',
    sourcemap: false,
    define: {
      ...ORCAD_COMMONJS_MODULE_OPTIONS.define,
      'process.env.NODE_ENV': '"production"'
    },
    logLevel: 'error'
  })
}

export async function buildOrcadCli(outfile) {
  const options = {
    bundle: true,
    platform: 'node',
    target: ORCAD_SERVER_BUILD_TARGET,
    format: 'cjs',
    plugins: ORCAD_BUNDLE_PLUGINS,
    metafile: true,
    minify: true,
    sourcemap: false,
    logLevel: 'error'
  }
  const main = await build({
    ...options,
    entryPoints: [join(root, 'src/cli/cli-main.ts')],
    outfile: join(dirname(outfile), basename(ORCAD_CLI_MAIN_FILENAME))
  })
  const entry = await build({
    ...options,
    entryPoints: [
      { in: join(root, 'src/cli/index.ts'), out: basename(outfile, '.js') },
      { in: join(root, 'src/cli/cli-mcp.ts'), out: basename(ORCAD_CLI_MCP_FILENAME, '.js') }
    ],
    outdir: dirname(outfile),
    external: ['./cli-main.js', './cli-mcp.js'],
    // Require the CJS sibling without rewriting the full CLI's dynamic file URL imports.
    supported: { 'dynamic-import': false }
  })
  return {
    metafile: {
      inputs: { ...main.metafile.inputs, ...entry.metafile.inputs },
      outputs: { ...main.metafile.outputs, ...entry.metafile.outputs }
    }
  }
}

export function writeOrcadCliPackage(outDir) {
  const { version: cliVersion } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  // Why commit: the stamp keys one serve-supervisor snapshot per build.
  const cliPackage = {
    type: 'commonjs',
    private: true,
    version: cliVersion,
    commit: resolveBuildSourceCommit(),
    cliEntrySha256: createHash('sha256')
      .update(readFileSync(join(outDir, ORCAD_CLI_ENTRY_FILENAME)))
      .digest('hex'),
    cliMainSha256: createHash('sha256')
      .update(readFileSync(join(outDir, ORCAD_CLI_MAIN_FILENAME)))
      .digest('hex'),
    cliMcpSha256: createHash('sha256')
      .update(readFileSync(join(outDir, ORCAD_CLI_MCP_FILENAME)))
      .digest('hex')
  }
  writeFileSync(join(outDir, ORCAD_CLI_PACKAGE_FILENAME), `${JSON.stringify(cliPackage)}\n`)
}

const sha256File = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

export function buildOrcadBoot(outfile) {
  const serverSha256 = sha256File(join(dirname(outfile), ORCAD_SERVER_ENTRY_FILENAME))
  return build({
    ...ORCAD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, ORCAD_BOOT_ENTRY_POINT)],
    bundle: true,
    platform: 'node',
    target: ORCAD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile,
    metafile: true,
    minify: true,
    sourcemap: false,
    define: {
      ...ORCAD_COMMONJS_MODULE_OPTIONS.define,
      ORCAD_SERVER_SHA256: JSON.stringify(serverSha256)
    },
    logLevel: 'error'
  })
}

const LAUNCHER_BUILD_PLACEHOLDER = '__ORCAD_LAUNCHER_BUILD__'

/** Copies the plain launcher, filling in what it must know before any Orca code can load. */
export function buildOrcadLauncher(outfile) {
  const runtimes = Object.fromEntries(
    Object.entries({ ...NODE_RUNTIME_ASSETS, ...NODE_RUNTIME_COMPAT_ASSETS }).map(
      ([target, { executableSha256 }]) => [
        target,
        {
          sha256: executableSha256,
          path: orcadNodeRuntimeRelativePath(target, executableSha256)
        }
      ]
    )
  )
  const constants = {
    // The boot digest covers the server digest, so the launcher's hash still names the whole build.
    boot: {
      filename: ORCAD_BOOT_FILENAME,
      sha256: sha256File(join(dirname(outfile), ORCAD_BOOT_FILENAME))
    },
    channelEnv: ORCAD_BUNDLED_LAUNCHER_ENV,
    configurationExitCode: ORCAD_EXIT_CONFIGURATION,
    files: {
      runtimeMarker: ORCAD_NODE_RUNTIME_MARKER_FILENAME,
      target: ORCAD_SERVER_TARGET_FILENAME,
      version: ORCAD_VERSION_FILENAME
    },
    minimumNodeMajor: ORCAD_SERVER_NODE_MAJOR,
    nodeVersion: NODE_RUNTIME_PIN.version,
    runtimes
  }
  const [before, after, ...rest] = readFileSync(
    join(root, ORCAD_LAUNCHER_ENTRY_POINT),
    'utf8'
  ).split(LAUNCHER_BUILD_PLACEHOLDER)
  if (after === undefined || rest.length > 0) {
    throw new Error(`${ORCAD_LAUNCHER_ENTRY_POINT} must use ${LAUNCHER_BUILD_PLACEHOLDER} once`)
  }
  writeFileSync(outfile, `${before}${JSON.stringify(constants)}${after}`)
}
