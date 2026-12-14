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
  TOPOD_SERVER_ENTRY_FILENAME
} = require('../../../../src/shared/remote-runtime/topod-distribution/topod-artifacts.ts')
const { darkBuildDefines } = require('../../../dark-build-switches.cjs')

export const TOPOD_ENTRY_POINT = 'src/main/topod/main.ts'
export const TOPOD_LAUNCHER_ENTRY_POINT = 'src/main/topod/launcher.ts'
export const TOPOD_SERVER_BUILD_TARGET = 'node24'
// Host entry points must load before Topo selects its bundled runtime.
const TOPOD_COMPAT_BUILD_TARGET = 'node18'
export const TOPOD_CHILD_ENTRY_POINTS = {
  environmentStore:
    'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts',
  watcher: 'src/main/ipc/filesystem/watcher-process/parcel-watcher-process-entry.ts',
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
  portScanCommandWorker: 'src/main/ports/port-scan-command-worker-entry.ts',
  commandPathDirectoryWorker: 'src/main/ipc/command-path/command-path-directory-worker-entry.ts',
  sessionScanner: 'src/main/ai-vault/scan-service/session-scanner-service-entry.ts',
  workerThreadChildProcess:
    'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts',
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

/** Each child ships flat beside topod.js under its source basename; the runtime resolvers look there. */
export function topodChildOutputFilename(entryPoint) {
  return basename(entryPoint).replace(/\.ts$/, '.js')
}

export const TOPOD_EXTERNAL_MODULES = ['electron', 'node-pty', '@parcel/watcher', 'fsevents']

// Bundled ESM resolves from the deployed bundle, like CommonJS __filename.
// Shipped topod builds always fold e2e-only paths away; E2E builds pass TOPO_E2E_BUILD=1 without a release identity.
const TOPOD_BUILD_MODE =
  process.env.TOPO_E2E_BUILD === '1' && !process.env.TOPO_BUILD_IDENTITY ? 'e2e' : 'production'

export const TOPOD_COMMONJS_MODULE_OPTIONS = {
  banner: {
    js: 'var __topodModuleUrl = require("node:url").pathToFileURL(__filename).href;'
  },
  define: {
    'import.meta.url': '__topodModuleUrl',
    'import.meta.env.MODE': JSON.stringify(TOPOD_BUILD_MODE),
    // Slot-only natives (the registry binding) fail closed instead of searching parent node_modules.
    'process.env.TOPO_TOPOD_SLOT_BUNDLE': JSON.stringify('1'),
    // Define every dark switch explicitly so shipped topod builds fold TOPO_LAYOUT_OWNER_IS_MAIN to false.
    ...darkBuildDefines()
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

const LAYOUT_OWNER_SWITCH_IMPORT_RE =
  /^import\s*\{\s*TOPO_LAYOUT_OWNER_IS_MAIN\s*\}\s*from\s*['"][^'"]*\/layout-owner-switch(?:\.ts)?['"];?\r?$/gm

// esbuild does not cross-module inline imported constants; replace switch-off imports with a compile-time define so dead branches tree-shake.
const foldOffLayoutOwnerSwitch = {
  name: 'fold-off-layout-owner-switch',
  setup(pluginBuild) {
    if (darkBuildDefines().TOPO_LAYOUT_OWNER !== '"window"') {
      return
    }
    pluginBuild.initialOptions.define = {
      ...pluginBuild.initialOptions.define,
      TOPO_LAYOUT_OWNER_IS_MAIN: 'false'
    }
    pluginBuild.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, async ({ path }) => {
      if (path.endsWith('layout-owner-switch.ts')) {
        return null
      }
      const source = await readFile(path, 'utf8')
      if (!source.includes('TOPO_LAYOUT_OWNER_IS_MAIN')) {
        return null
      }
      const contents = source.replace(LAYOUT_OWNER_SWITCH_IMPORT_RE, '')
      if (contents === source) {
        return null
      }
      return { contents, loader: 'ts', resolveDir: dirname(path) }
    })
  }
}

// Every topod bundle (server, children, CLI) must share these, or one ships a UMD build that cannot load (#33592).
export const TOPOD_BUNDLE_PLUGINS = [
  jsoncParserEsm,
  externalNativeAddons,
  claudeSdkAsciiDeviceNames,
  foldOffLayoutOwnerSwitch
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
    await buildTopodEntryBundle(unminified, false)
    const source = readFileSync(unminified, 'utf8')
    const nonAscii = findNonAsciiSource(source)
    return nonAscii ? moduleAtOffset(source, nonAscii.offset) : null
  } finally {
    rmSync(unminified, { force: true })
  }
}

export async function buildTopodEntry(outfile) {
  const result = await buildTopodEntryBundle(outfile, true)
  const source = escapeLegalCommentTail(readFileSync(outfile, 'utf8'))
  writeFileSync(outfile, source)
  const nonAscii = findNonAsciiSource(source)
  if (nonAscii) {
    const module = await nonAsciiModule(outfile)
    throw new Error(
      `topod server bundle has a non-ASCII character at offset ${nonAscii.offset} ` +
        `(line ${nonAscii.line}${module ? `, from ${module}` : ''}): ...${nonAscii.excerpt}... ` +
        'Write it as a \\uXXXX escape in the source regex or String.raw template.'
    )
  }
  if (TOPOD_BUILD_MODE === 'production') {
    verifyProductionTestSeamsInTarget(outfile, 'topod server bundle')
  }
  return result
}

function buildTopodEntryBundle(outfile, minify) {
  return build({
    ...TOPOD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, TOPOD_ENTRY_POINT)],
    bundle: true,
    platform: 'node',
    target: TOPOD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile,
    external: TOPOD_EXTERNAL_MODULES,
    plugins: TOPOD_BUNDLE_PLUGINS,
    metafile: true,
    minify,
    // Licenses stay in the bundle as a trailing comment, which `escapeLegalCommentTail` keeps ASCII.
    legalComments: 'eof',
    sourcemap: false,
    define: {
      ...TOPOD_COMMONJS_MODULE_OPTIONS.define,
      'process.env.NODE_ENV': '"production"'
    },
    logLevel: 'error'
  })
}

export function buildTopodCli(outfile) {
  return build({
    entryPoints: [join(root, 'src/cli/index.ts')],
    bundle: true,
    platform: 'node',
    target: TOPOD_COMPAT_BUILD_TARGET,
    format: 'cjs',
    outfile,
    plugins: TOPOD_BUNDLE_PLUGINS,
    metafile: true,
    minify: true,
    sourcemap: false,
    logLevel: 'error'
  })
}

export function buildTopodLauncher(outfile) {
  const serverSha256 = createHash('sha256')
    .update(readFileSync(join(dirname(outfile), TOPOD_SERVER_ENTRY_FILENAME)))
    .digest('hex')
  return build({
    ...TOPOD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, TOPOD_LAUNCHER_ENTRY_POINT)],
    bundle: true,
    platform: 'node',
    target: TOPOD_COMPAT_BUILD_TARGET,
    format: 'cjs',
    outfile,
    metafile: true,
    minify: true,
    sourcemap: false,
    define: {
      ...TOPOD_COMMONJS_MODULE_OPTIONS.define,
      TOPOD_SERVER_SHA256: JSON.stringify(serverSha256)
    },
    logLevel: 'error'
  })
}
