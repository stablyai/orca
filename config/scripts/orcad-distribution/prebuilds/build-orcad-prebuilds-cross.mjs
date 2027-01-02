#!/usr/bin/env node
// Cross-builds the linux-riscv64-glibc server slot on a Linux host with Debian's riscv64 GCC cross toolchain (see
// cross-riscv64.Dockerfile): neither GitHub-hosted runners nor nodejs.org publish riscv64 artifacts. The addons and
// C helpers compile against the toolchain's real glibc 2.36 sysroot, below the 2.38 the pinned riscv64 Node itself
// needs, and cargo links the Rust PTY host with the same compiler through buildOrcaTerminalHost. Output matches
// build-orcad-prebuilds.mjs (out/orcad-prebuilds/<slot>/ plus its manifest entry) and the template stages the
// watcher addon this writes from the path orcad-watcher-package.mjs reads. Every ELF is verified for EM_RISCV and
// the slot's glibc floor. node-gyp keys its OS off the host, so run this on Linux (the Dockerfile does).
// Usage: node config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds-cross.mjs [--target linux-riscv64-glibc]
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  ORCAD_PROVIDER_EXEC_SLOT_FILE,
  ORCAD_TERMINAL_HOST_SLOT_FILE,
  ORCAD_WORKTREE_COW_CLONE_SLOT_FILE
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { NODE_RUNTIME_PIN } from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import { buildOrcaTerminalHost } from '../../native-build/build-orca-terminal-host.mjs'
import { ORCAD_PREBUILDS_DIR } from './build-orcad-prebuilds.mjs'
import { stageNodeAddonApi } from './orcad-prebuild-node-gyp.mjs'
import {
  SLOT_NAPI_VERSION,
  findPostBaselineNodeApiNames,
  findSlotProblems,
  highestGlibcNeed,
  mergeManifest,
  prebuildCompileGypi,
  readManifest,
  sha256Of,
  slotGlibcFloor
} from './orcad-prebuild-slot-contents.mjs'
import { preparePinnedNodeDir } from './pinned-node-downloads.mjs'
import { watcherSourceBuildPath, watcherVersion } from '../server-bundle/orcad-watcher-package.mjs'
import { ensureRustupTarget } from '../../native-build/rustup-target.mjs'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'
import floors from '../../native-build/linux/verify-linux-glibc-floor.cjs'
import { runProcessSync } from '@orca/process-host'

const require = createRequire(import.meta.url)
const ROOT = join(import.meta.dirname, '../../..', '..')
const WORK_DIR = join(ROOT, 'out', 'orcad-prebuild-cross-work')
// Debian's gcc-riscv64-linux-gnu; ORCA_RISCV64_TOOLCHAIN_PREFIX points at another vendor's prefix.
export const CROSS_TOOLCHAIN_PREFIX = 'riscv64-linux-gnu'
const RISCV64_RUST_TARGET = 'riscv64gc-unknown-linux-gnu'
// Same as build-provider-exec.mjs and build-worktree-cow-clone.mjs: -std=c11 sources carry their feature macros.
const C_WARNINGS = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror']
// Same as build-journal-file-lock.mjs: no -std, so glibc keeps its default feature macros.
const JOURNAL_LOCK_WARNINGS = ['-O2', '-Wall', '-Wextra', '-Werror']
// Mirrors LINUX_STATIC_HARDENING in those scripts: a build host newer than the floor links statically, and a
// cross sysroot cannot know the target's loader path either.
const C_STATIC_HARDENING = [
  '-fstack-protector-strong',
  '-D_FORTIFY_SOURCE=2',
  '-Wl,-z,relro,-z,now',
  '-static'
]

function argument(name, fallback) {
  const inline = process.argv.find((arg) => arg.startsWith(`${name}=`))
  const index = process.argv.indexOf(name)
  const value = inline
    ? inline.slice(name.length + 1)
    : index === -1
      ? null
      : process.argv[index + 1]
  return value ?? fallback
}

/** `linux-riscv64-glibc`: the one slot without a runner or an npm prebuild of its watcher. */
export function parseCrossTarget(target) {
  const match = /^linux-(riscv64)-glibc$/.exec(target ?? '')
  if (!match) {
    throw new Error(`Unsupported cross-build target: ${target} (only linux-riscv64-glibc)`)
  }
  return { slot: target, arch: match[1], libc: 'glibc' }
}

/** The GNU cross tools, plus node-gyp's view of them. */
export function crossToolchain(prefix = CROSS_TOOLCHAIN_PREFIX) {
  const cc = `${prefix}-gcc`
  const cxx = `${prefix}-g++`
  const ar = `${prefix}-ar`
  return {
    cc,
    cxx,
    ar,
    env: { ...process.env, CC: cc, CXX: cxx, AR: ar }
  }
}

function run(program, args, options) {
  const result = runProcessSync({ program, args, stdio: 'inherit', timeoutMs: null, ...options })
  if (result.code !== 0) {
    throw new Error(`${program} ${args.join(' ')} exited ${result.code}`)
  }
  return result
}

function requireTool(program, probeArgs, envName) {
  const explicit = envName && process.env[envName]
  const resolved = explicit ?? program
  const probe = spawnSync(resolved, probeArgs, { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) {
    throw new Error(
      `${resolved} is required to cross-build the riscv64 slot${
        envName ? ` (set ${envName} to its path)` : ''
      }; see cross-riscv64.Dockerfile`
    )
  }
  return resolved
}

function nodeGypRebuild({ cwd, arch, nodeDir, gypi, env }) {
  const args = [
    join(ROOT, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'),
    'rebuild',
    `--arch=${arch}`,
    `--nodedir=${nodeDir}`
  ]
  if (gypi) {
    args.push('--', '-I', gypi)
  }
  run(process.execPath, args, { cwd, env })
}

/** Executables get the full format check; `.node` addons are ET_DYN with no entry point, so they get the arch check the slot gate applies. */
function verifyRiscv64Elf(path, label, { executable = true } = {}) {
  try {
    if (executable) {
      verifyNativeBinaryFormat(path, 'linux', 'riscv64', { libc: 'glibc' })
    } else if (floors.readElfMachine(path) !== floors.ELF_MACHINE_BY_ARCH.riscv64) {
      throw new Error(
        `e_machine ${floors.readElfMachine(path)}, expected EM_RISCV (${floors.ELF_MACHINE_BY_ARCH.riscv64})`
      )
    }
  } catch (error) {
    throw new Error(`${label} is not a riscv64 glibc ELF: ${error.message}`, { cause: error })
  }
}

/** The patched node-pty (pnpm applies config/patches/node-pty@1.1.0.patch) against the pinned headers, N-API 8. */
function buildNodePty({ workDir, arch, nodeDir, env, gypi }) {
  const sourceDir = dirname(require.resolve('node-pty/package.json'))
  if (
    !readFileSync(join(sourceDir, 'binding.gyp'), 'utf8').includes('--no-as-needed,-l:libutil.so.1')
  ) {
    throw new Error(
      'node-pty is unpatched; run pnpm install so config/patches/node-pty@1.1.0.patch applies'
    )
  }
  const stagedDir = join(workDir, 'node-pty')
  mkdirSync(stagedDir, { recursive: true })
  for (const entry of ['package.json', 'binding.gyp', 'src']) {
    cpSync(join(sourceDir, entry), join(stagedDir, entry), { recursive: true })
  }
  stageNodeAddonApi(sourceDir, stagedDir)
  nodeGypRebuild({ cwd: stagedDir, arch, nodeDir, gypi, env })
  const pty = join(stagedDir, 'build', 'Release', 'pty.node')
  verifyRiscv64Elf(pty, 'pty.node', { executable: false })
  const newer = findPostBaselineNodeApiNames(readFileSync(pty))
  if (newer.length > 0) {
    throw new Error(`pty.node imports ${newer.join(', ')}, above N-API ${SLOT_NAPI_VERSION}`)
  }
  // cfsetispeed lives in libutil.so.1 before glibc 2.42 and moved to libc under a new version, so a build that
  // drops the dependency (zig's glibc stubs do) loads nowhere; the patch's -l:libutil.so.1 keeps it.
  const needed = floors.readDynamicInfo(pty, process.env.OBJDUMP || 'objdump').neededLibraries
  if (!needed.has('libutil.so.1')) {
    throw new Error(
      `pty.node must depend on libutil.so.1, found: ${[...needed].join(', ') || 'nothing'}`
    )
  }
  return pty
}

/** npm publishes no @parcel/watcher-linux-riscv64-glibc; the staged wrapper loads this file beside it. */
function buildWatcher({ arch, nodeDir, env, slot, workDir }) {
  // node_modules may be a read-only package store, so node-gyp runs on a copy.
  const sourceDir = dirname(require.resolve('@parcel/watcher/package.json'))
  const stagedDir = join(workDir, 'watcher')
  mkdirSync(stagedDir, { recursive: true })
  for (const entry of ['package.json', 'binding.gyp', 'src']) {
    cpSync(join(sourceDir, entry), join(stagedDir, entry), { recursive: true })
  }
  stageNodeAddonApi(sourceDir, stagedDir)
  nodeGypRebuild({ cwd: stagedDir, arch, nodeDir, env })
  const watcher = join(stagedDir, 'build', 'Release', 'watcher.node')
  verifyRiscv64Elf(watcher, 'watcher.node', { executable: false })
  const destination = watcherSourceBuildPath(slot, watcherVersion())
  mkdirSync(dirname(destination), { recursive: true })
  cpSync(watcher, destination)
  return destination
}

function buildC(cc, source, output, warnings, extra = []) {
  mkdirSync(dirname(output), { recursive: true })
  run(cc, [...warnings, ...C_STATIC_HARDENING, ...extra, join(ROOT, source), '-o', output], {
    cwd: ROOT
  })
  verifyRiscv64Elf(output, output)
  return output
}

function buildTerminalHost({ arch, toolchain, workDir }) {
  const crateRoot = join(ROOT, 'native', 'orca-terminal-host')
  // native/rust-toolchain.toml selects the pinned Rust here; the target std is the one addition.
  if (!ensureRustupTarget(RISCV64_RUST_TARGET, { cwd: crateRoot })) {
    throw new Error(`rustup could not install the ${RISCV64_RUST_TARGET} standard library`)
  }
  // buildRustBinary spawns cargo with this process's environment, so the cross tools ride in through cargo's
  // target-keyed variables (linker) and the cc crate's (C helpers inside -sys crates).
  const tripleKey = RISCV64_RUST_TARGET.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  Object.assign(process.env, {
    [`CARGO_TARGET_${tripleKey}_LINKER`]: toolchain.cc,
    [`CC_${RISCV64_RUST_TARGET}`]: toolchain.cc,
    [`CXX_${RISCV64_RUST_TARGET}`]: toolchain.cxx,
    [`AR_${RISCV64_RUST_TARGET}`]: toolchain.ar
  })
  const output = join(workDir, 'helpers', ORCAD_TERMINAL_HOST_SLOT_FILE)
  const built = buildOrcaTerminalHost(output, arch, { platform: 'linux', glibcFloor: 'riscv64' })
  if (!built) {
    throw new Error('orca-terminal-host cross build produced no binary')
  }
  return built
}

export async function buildCrossSlot({ target }) {
  if (process.platform !== 'linux') {
    throw new Error(
      'Run the cross build on Linux (cross-riscv64.Dockerfile): node-gyp derives OS flags from the host'
    )
  }
  const { slot, arch } = parseCrossTarget(target)
  // ORCA_RISCV64_TOOLCHAIN_PREFIX names another vendor's prefix (e.g. /opt/cross/bin/riscv64-linux-gnu):
  // every tool derives from it, so the probe runs the resulting gcc rather than the prefix itself.
  const toolchain = crossToolchain(
    process.env.ORCA_RISCV64_TOOLCHAIN_PREFIX ?? CROSS_TOOLCHAIN_PREFIX
  )
  const compiler = requireTool(toolchain.cc, ['-dumpmachine'], null)
  const workDir = join(WORK_DIR, slot)
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  const gypi = join(workDir, 'prebuild-compile.gypi')
  writeFileSync(gypi, prebuildCompileGypi())
  const nodeDir = await preparePinnedNodeDir({ target: slot, workDir: join(workDir, 'nodedir') })

  console.log(`[orcad-prebuilds] cross-building ${slot} with ${compiler} ...`)
  const pty = buildNodePty({ workDir, arch, nodeDir, env: toolchain.env, gypi })
  const watcher = buildWatcher({ arch, nodeDir, env: toolchain.env, slot, workDir })
  const helpers = join(workDir, 'helpers')
  const providerExec = buildC(
    toolchain.cc,
    'native/provider-exec/provider-exec.c',
    join(helpers, ORCAD_PROVIDER_EXEC_SLOT_FILE),
    C_WARNINGS
  )
  const cowClone = buildC(
    toolchain.cc,
    'native/worktree-cow-clone/main.c',
    join(helpers, ORCAD_WORKTREE_COW_CLONE_SLOT_FILE),
    C_WARNINGS,
    ['-pthread']
  )
  const journalLock = buildC(
    toolchain.cc,
    'native/journal-file-lock/main.c',
    join(helpers, 'journal-file-lock'),
    JOURNAL_LOCK_WARNINGS
  )
  const terminalHost = buildTerminalHost({ arch, toolchain, workDir })

  const slotDir = join(ORCAD_PREBUILDS_DIR, slot)
  const files = [
    ['journal-file-lock', journalLock],
    ['pty.node', pty],
    [ORCAD_PROVIDER_EXEC_SLOT_FILE, providerExec],
    [ORCAD_TERMINAL_HOST_SLOT_FILE, terminalHost],
    [ORCAD_WORKTREE_COW_CLONE_SLOT_FILE, cowClone]
  ]
  rmSync(slotDir, { recursive: true, force: true })
  const hashes = {}
  for (const [relative, source] of files) {
    const destination = join(slotDir, ...relative.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(source, destination)
    hashes[relative] = sha256Of(destination)
    console.log(`[orcad-prebuilds] stored ${slot}/${relative}`)
  }

  // Same gates as build-orcad-prebuilds.mjs: arch, then the slot's symbol floor (static helpers carry none).
  const glibcFloor = slotGlibcFloor(slot)
  const binaries = floors.collectNativeBinaries(slotDir)
  for (const binary of binaries) {
    const violation = floors.findArchViolation(binary, arch, slotDir)
    if (violation) {
      throw new Error(`[orcad-prebuilds] ${binary} is ${violation.actual}, expected ${arch}`)
    }
  }
  floors.verifyLinuxGlibcFloor(slotDir, { targetArch: arch, glibcFloor })
  const objdump = process.env.OBJDUMP || 'objdump'
  const glibcNeed = highestGlibcNeed(
    binaries,
    (path) => floors.readDynamicInfo(path, objdump).versionNeeds
  )
  const manifest = mergeManifest(readManifest(ORCAD_PREBUILDS_DIR), {
    slot,
    version: require('node-pty/package.json').version,
    napi: SLOT_NAPI_VERSION,
    nodeHeaders: NODE_RUNTIME_PIN.version,
    entry: {
      platform: 'linux',
      arch,
      libc: 'glibc',
      glibc: glibcNeed,
      napi: SLOT_NAPI_VERSION,
      files: hashes
    }
  })
  const manifestPath = join(ORCAD_PREBUILDS_DIR, 'manifest.json')
  writeFileSync(`${manifestPath}.${process.pid}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`)
  renameSync(`${manifestPath}.${process.pid}.tmp`, manifestPath)
  const problems = findSlotProblems(manifest, ORCAD_PREBUILDS_DIR, [slot])
  if (problems.length > 0) {
    throw new Error(`[orcad-prebuilds] ${slot} failed verification: ${problems.join('; ')}`)
  }
  console.log(
    `[orcad-prebuilds] manifest: ${slot} (glibc ${glibcNeed}, N-API ${SLOT_NAPI_VERSION}); watcher at ${watcher}`
  )
  return { slotDir, watcher }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildCrossSlot({ target: argument('--target', 'linux-riscv64-glibc') })
}
