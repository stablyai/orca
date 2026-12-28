#!/usr/bin/env node
// Ship self-contained builtins-only CommonJS WSL hook/network/profile/Codex/SQLite/OpenCode text-task programs via out/relay/wsl extraResources.
import { build } from 'esbuild'
import { JSONC_PARSER_ESM_ALIAS } from '../../../build-plugins/jsonc-parser-esm.ts'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OPENCODE_SQLITE_READER_FILENAME,
  OPENCODE_WSL_TEXT_TASK_FILENAME,
  WSL_CLAUDE_PROFILE_HELPER_FILENAME,
  WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME,
  WSL_CODEX_CONFIG_SYNC_HELPER_FILENAME
} from '../../../../src/shared/remote-runtime/orcad-distribution/remote-bundle-artifacts.ts'

const __dirname = import.meta.dirname
const ROOT = join(__dirname, '../../..', '..')
// Why: lets a contract test build into a temp tree instead of clobbering a developer's out/relay.
const OUT_ROOT = process.env.ORCA_WSL_GUEST_OUT_ROOT ?? join(ROOT, 'out', 'relay')
const RELAY_VERSION = '0.1.0'

const outDir = join(OUT_ROOT, 'wsl')
// Why: the SSH relay's per-platform directories are gone; a stale one must not ship.
rmSync(OUT_ROOT, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

// These run only on the Node that runWslGuestNodeHelper installs; the others may run on the user's own Node 18.
const PINNED_NODE_ONLY = { target: 'node24' }

async function bundle(entry, outfile, extra = {}) {
  await build({
    entryPoints: [join(ROOT, entry)],
    bundle: true,
    alias: JSONC_PARSER_ESM_ALIAS,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    outfile: join(outDir, outfile),
    sourcemap: false,
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    ...extra
  })

  // UMD requires can escape esbuild's import graph. Run each file without the repo's dependencies.
  const cwd = mkdtempSync(join(tmpdir(), 'wsl-guest-'))
  try {
    copyFileSync(join(outDir, outfile), join(cwd, outfile))
    const { error, signal, stderr } = spawnSync(process.execPath, [outfile], {
      cwd,
      env: { HOME: cwd, USERPROFILE: cwd },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000
    })
    if (error) {
      throw error
    }
    // Several helpers reject missing arguments after loading successfully.
    if (signal || /MODULE_NOT_FOUND|Cannot find (module|package)|^\w*Error\b/m.test(stderr)) {
      throw new Error(`WSL guest ${outfile} failed to load: ${signal ?? stderr}`)
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

function stampVersion(bundleFile, versionFile) {
  const hash = createHash('sha256')
    .update(readFileSync(join(outDir, bundleFile)))
    .digest('hex')
    .slice(0, 12)
  writeFileSync(join(outDir, versionFile), `${RELAY_VERSION}+${hash}`)
}

await bundle('src/wsl-guest/wsl-agent-hook-relay.ts', 'wsl-agent-hook-relay.js')
stampVersion('wsl-agent-hook-relay.js', '.version')
console.log(`Built WSL hook relay → ${outDir}/wsl-agent-hook-relay.js`)

await bundle('src/wsl-guest/wsl-browser-network-relay.ts', 'wsl-browser-network-relay.js')
stampVersion('wsl-browser-network-relay.js', '.browser-network-version')
console.log(`Built WSL browser network relay → ${outDir}/wsl-browser-network-relay.js`)

await bundle(
  'src/main/claude-accounts/profiles/wsl/claude-profile-wsl-entry.ts',
  WSL_CLAUDE_PROFILE_HELPER_FILENAME,
  PINNED_NODE_ONLY
)
await bundle(
  'src/main/codex/history/shared-store/codex-account-history-wsl-entry.ts',
  WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME,
  PINNED_NODE_ONLY
)
await bundle(
  'src/main/codex/configuration/settings/codex-config-sync-wsl-entry.ts',
  WSL_CODEX_CONFIG_SYNC_HELPER_FILENAME,
  PINNED_NODE_ONLY
)
await bundle(
  'src/main/ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-process-entry.ts',
  OPENCODE_SQLITE_READER_FILENAME,
  { external: ['electron'] }
)
await bundle(
  'src/main/opencode/text-tasks/wsl/opencode-wsl-text-task-entry.ts',
  OPENCODE_WSL_TEXT_TASK_FILENAME
)

console.log('WSL guest build complete.')
