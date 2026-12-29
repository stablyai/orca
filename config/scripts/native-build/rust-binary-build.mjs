import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { MACOS_DEPLOYMENT_TARGET } from './posix/build-provider-exec.mjs'
import { verifyNativeBinaryFormat } from './native-binary-format.mjs'
import {
  findDynamicVcRuntimeImports,
  readPeImportedDllNames
} from './windows/windows-pe-imports.mjs'
import glibcVerification from './linux/verify-linux-glibc-floor.cjs'
import { ensureRustupTarget } from './rustup-target.mjs'

const TARGETS = {
  darwin: { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' },
  win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
  linux: {
    x64: 'x86_64-unknown-linux-gnu',
    arm64: 'aarch64-unknown-linux-gnu',
    riscv64: 'riscv64gc-unknown-linux-gnu'
  }
}

const LINUX_MUSL_TARGETS = {
  x64: 'x86_64-unknown-linux-musl',
  arm64: 'aarch64-unknown-linux-musl'
}

const SHARED_FINGERPRINT_FILES = [
  'native/rust-toolchain.toml',
  'config/scripts/native-build/rust-binary-build.mjs',
  'config/scripts/native-build/rustup-target.mjs',
  'config/scripts/native-build/native-binary-format.mjs',
  'config/scripts/native-build/posix/build-provider-exec.mjs',
  'config/scripts/native-build/windows/windows-pe-imports.mjs',
  'config/scripts/native-build/linux/verify-linux-glibc-floor.cjs'
]

function collectRustSourceFiles(dir, prefix = '') {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  )) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...collectRustSourceFiles(join(dir, entry.name), rel))
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      files.push(rel)
    }
  }
  return files
}

function resolveLinuxMuslTarget(arch, { cwd, allowInstall = true }) {
  const muslTarget = LINUX_MUSL_TARGETS[arch]
  if (!muslTarget) {
    return null
  }
  const installed = spawnSync('rustup', ['target', 'list', '--installed'], {
    cwd,
    encoding: 'utf8'
  })
  if (installed.status !== 0) {
    return null
  }
  if (
    installed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(muslTarget)
  ) {
    return muslTarget
  }
  if (!allowInstall) {
    return null
  }
  const add = spawnSync('rustup', ['target', 'add', muslTarget], { cwd, stdio: 'inherit' })
  return add.status === 0 ? muslTarget : null
}

function detectLinuxHostLibc() {
  if (process.platform !== 'linux') {
    return 'host'
  }
  try {
    const report = process.report?.getReport?.()
    if (report && typeof report === 'object' && report.header?.glibcVersionRuntime) {
      return 'host-gnu'
    }
  } catch {}
  return 'host-musl'
}

function detectRustHostTriple(cwd) {
  const probe = spawnSync('rustc', ['-vV'], { cwd, encoding: 'utf8' })
  if (probe.status !== 0) {
    return null
  }
  const line = probe.stdout
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith('host:'))
  const triple = line ? line.slice('host:'.length).trim() : ''
  return triple.length > 0 ? triple : null
}

function hasInstalledMuslSysrootOnDisk(muslTarget) {
  const rustupHome = process.env.RUSTUP_HOME || (homedir() ? join(homedir(), '.rustup') : '')
  if (!rustupHome) {
    return false
  }
  const toolchainsDir = join(rustupHome, 'toolchains')
  if (!existsSync(toolchainsDir)) {
    return false
  }
  try {
    for (const entry of readdirSync(toolchainsDir)) {
      if (existsSync(join(toolchainsDir, entry, 'lib', 'rustlib', muslTarget))) {
        return true
      }
    }
  } catch {}
  return false
}

function cargoRustflagsTag(targetTriple, platform, arch) {
  const effectiveTriple =
    targetTriple === 'host-musl'
      ? (LINUX_MUSL_TARGETS[arch] ?? null)
      : !targetTriple || targetTriple.startsWith('host')
        ? (TARGETS[platform]?.[arch] ?? null)
        : targetTriple
  const targetEnvKey = effectiveTriple
    ? `CARGO_TARGET_${effectiveTriple.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_RUSTFLAGS`
    : null
  return [
    `:rustflags=${process.env.RUSTFLAGS ?? ''}`,
    `:encoded=${process.env.CARGO_ENCODED_RUSTFLAGS ?? ''}`,
    `:targetflags=${targetEnvKey ? (process.env[targetEnvKey] ?? '') : ''}`
  ].join('')
}

function appendStaticCrtEnv(baseEnv) {
  if (typeof baseEnv.CARGO_ENCODED_RUSTFLAGS === 'string' && baseEnv.CARGO_ENCODED_RUSTFLAGS) {
    return {
      CARGO_ENCODED_RUSTFLAGS: `${baseEnv.CARGO_ENCODED_RUSTFLAGS}\x1f-C\x1ftarget-feature=+crt-static`
    }
  }
  return {
    RUSTFLAGS: [baseEnv.RUSTFLAGS, '-C target-feature=+crt-static'].filter(Boolean).join(' ')
  }
}

function resolveGlibcFloorProfile(floorName = 'desktop') {
  if (floorName === 'server') {
    return glibcVerification.SERVER_SLOT_GLIBC_FLOOR
  }
  if (floorName === 'compat') {
    return glibcVerification.COMPAT_SLOT_GLIBC_FLOOR
  }
  if (floorName === 'riscv64') {
    return glibcVerification.RISCV64_SLOT_GLIBC_FLOOR
  }
  if (floorName === 'desktop') {
    return glibcVerification.DESKTOP_GLIBC_FLOOR
  }
  throw new Error(
    `Unknown --glibc-floor value '${floorName}' (expected desktop, server, compat, or riscv64)`
  )
}

export function parseGlibcFloorArg(argv = process.argv.slice(2)) {
  const flag = argv.find((arg) => arg.startsWith('--glibc-floor='))
  if (flag) {
    return flag.slice('--glibc-floor='.length)
  }
  const idx = argv.indexOf('--glibc-floor')
  if (idx !== -1) {
    const next = argv[idx + 1]
    if (!next || next.startsWith('-')) {
      throw new Error('Missing value for --glibc-floor (expected desktop, server, or compat)')
    }
    return next
  }
  return 'desktop'
}

export function rustBinaryFingerprint(
  { crateName, wrapperScript },
  root,
  platform,
  arch,
  targetTriple = 'host',
  glibcFloor = 'desktop'
) {
  const deployTag = platform === 'darwin' ? `:macos=${MACOS_DEPLOYMENT_TARGET}` : ''
  const floorTag = platform === 'linux' ? `:glibc-floor=${glibcFloor}` : ''
  const rustflagsTag = cargoRustflagsTag(targetTriple, platform, arch)
  const hash = createHash('sha256').update(
    `${platform}:${arch}:${targetTriple}${deployTag}${floorTag}${rustflagsTag}`
  )
  const staticFiles = [
    `native/${crateName}/Cargo.toml`,
    `native/${crateName}/Cargo.lock`,
    `native/${crateName}/.cargo/config.toml`,
    wrapperScript,
    ...SHARED_FINGERPRINT_FILES
  ]
  const rustSources = collectRustSourceFiles(join(root, 'native', crateName, 'src')).map(
    (rel) => `native/${crateName}/src/${rel}`
  )
  for (const file of [...staticFiles, ...rustSources]) {
    hash
      .update('\0')
      .update(file)
      .update('\0')
      .update(readFileSync(join(root, file)))
  }
  return hash.digest('hex')
}

function verifyBuiltRustBinary(crateName, filePath, platform, arch) {
  const bytes = readFileSync(filePath)
  verifyNativeBinaryFormat(bytes, platform, arch)
  if (platform === 'win32') {
    const vcImports = findDynamicVcRuntimeImports(readPeImportedDllNames(bytes))
    if (vcImports.length > 0) {
      throw new Error(
        `${crateName}.exe imports ${vcImports.join(', ')}; static CRT is required (.cargo/config.toml).`
      )
    }
  }
}

export function buildRustBinary(
  spec,
  output,
  arch = process.arch,
  { platform = process.platform, optional = false, glibcFloor = 'desktop' } = {}
) {
  const { crateName, fallbackLabel } = spec
  const validatedFloorProfile = resolveGlibcFloorProfile(glibcFloor)
  const glibcFloorProfile = platform === 'linux' ? validatedFloorProfile : undefined
  const root = resolve(import.meta.dirname, '../../..')
  const crateRoot = join(root, 'native', crateName)
  mkdirSync(dirname(output), { recursive: true })

  const stamp = `${output}.sha256`
  const isHostBuild = platform === process.platform && arch === process.arch
  const defaultTarget = isHostBuild ? null : (TARGETS[platform]?.[arch] ?? null)
  if (!isHostBuild && !defaultTarget) {
    throw new Error(`Unsupported ${crateName} cross-build target: ${platform}/${arch}`)
  }
  const expectedStampLine = (targetTriple) => {
    const fp = rustBinaryFingerprint(spec, root, platform, arch, targetTriple, glibcFloor)
    const outSha = existsSync(output)
      ? createHash('sha256').update(readFileSync(output)).digest('hex')
      : ''
    return { fp, record: `${targetTriple}:${fp}:${outSha}` }
  }
  const hostLibc = detectLinuxHostLibc()
  // Check cache BEFORE invoking rustup so cache hits spawn zero subprocesses and verify binary integrity.
  // On Linux glibc hosts, a cached musl build hits without rustup; a cached host-gnu build checks
  // only already-installed rustup targets (never triggering downloads) so installing musl upgrades it.
  const preRustupTargets =
    platform === 'linux' && isHostBuild && LINUX_MUSL_TARGETS[arch]
      ? hostLibc === 'host-musl'
        ? [LINUX_MUSL_TARGETS[arch], 'host-musl']
        : hasInstalledMuslSysrootOnDisk(LINUX_MUSL_TARGETS[arch])
          ? [LINUX_MUSL_TARGETS[arch]]
          : [LINUX_MUSL_TARGETS[arch], 'host-gnu']
      : [defaultTarget ?? 'host']
  const tryCacheHit = (allowedTargets) => {
    if (!existsSync(output) || !existsSync(stamp)) {
      return false
    }
    try {
      const rawStamp = readFileSync(stamp, 'utf8').trim()
      const colonIdx = rawStamp.indexOf(':')
      if (colonIdx <= 0) {
        return false
      }
      const cachedTarget = rawStamp.slice(0, colonIdx)
      if (
        !allowedTargets.includes(cachedTarget) ||
        rawStamp !== expectedStampLine(cachedTarget).record
      ) {
        return false
      }
      if (platform !== 'win32') {
        chmodSync(output, 0o755)
      }
      verifyBuiltRustBinary(crateName, output, platform, arch)
      if (platform === 'linux') {
        glibcVerification.verifyLinuxGlibcFloor(output, {
          targetArch: arch,
          glibcFloor: glibcFloorProfile
        })
      }
      return true
    } catch {
      return false
    }
  }
  if (tryCacheHit(preRustupTargets)) {
    return output
  }

  const hasValidHostFallback =
    platform === 'linux' && isHostBuild && hostLibc === 'host-gnu' && tryCacheHit(['host-gnu'])
  const muslTarget =
    platform === 'linux' && isHostBuild
      ? resolveLinuxMuslTarget(arch, { cwd: crateRoot, allowInstall: !hasValidHostFallback })
      : null
  const target = muslTarget ?? defaultTarget
  const resolvedTargetLabel = target ?? hostLibc
  if (hasValidHostFallback && resolvedTargetLabel === 'host-gnu') {
    return output
  }
  if (tryCacheHit([resolvedTargetLabel])) {
    return output
  }
  const fingerprint = rustBinaryFingerprint(
    spec,
    root,
    platform,
    arch,
    resolvedTargetLabel,
    glibcFloor
  )

  const removeOwnedOutput = () => {
    rmSync(output, { force: true })
    rmSync(stamp, { force: true })
  }

  const cargoCheck = spawnSync('cargo', ['--version'], { cwd: crateRoot, stdio: 'ignore' })
  if (cargoCheck.status !== 0) {
    if (optional) {
      removeOwnedOutput()
      console.warn(`[native-build] cargo not available; skipping optional ${crateName} build`)
      return null
    }
    throw new Error(`cargo is required to build native/${crateName}`)
  }

  const targetDir = join(crateRoot, 'target')
  // On Alpine (host-musl without rustup), pass explicit --target <host triple> so RUSTFLAGS
  // +crt-static applies only to target binaries and never breaks host proc-macros (serde_derive).
  const isHostMuslFallback = !target && hostLibc === 'host-musl'
  const buildTarget = target ?? (isHostMuslFallback ? detectRustHostTriple(crateRoot) : null)
  // Why: rustup installs only the host std, so x64 packaging on arm64 Mac runners fails with E0463.
  if (buildTarget && platform === 'darwin') {
    ensureRustupTarget(buildTarget, { cwd: crateRoot })
  }
  const useStaticCrt = Boolean(muslTarget || (isHostMuslFallback && buildTarget))
  const env = {
    ...process.env,
    ...(platform === 'darwin' ? { MACOSX_DEPLOYMENT_TARGET: MACOS_DEPLOYMENT_TARGET } : {}),
    ...(useStaticCrt ? appendStaticCrtEnv(process.env) : {})
  }
  const args = [
    'build',
    '--release',
    '--locked',
    '--manifest-path',
    join(crateRoot, 'Cargo.toml'),
    '--target-dir',
    targetDir,
    ...(buildTarget ? ['--target', buildTarget] : [])
  ]
  const res = spawnSync('cargo', args, { cwd: crateRoot, env, stdio: 'inherit' })
  if (res.status !== 0) {
    if (optional) {
      removeOwnedOutput()
      console.warn(`[native-build] ${crateName} build failed; falling back to ${fallbackLabel}`)
      return null
    }
    throw new Error(`${crateName} cargo build failed with status ${res.status ?? 1}`)
  }

  const binName = platform === 'win32' ? `${crateName}.exe` : crateName
  const builtPath = join(targetDir, ...(buildTarget ? [buildTarget] : []), 'release', binName)
  verifyBuiltRustBinary(crateName, builtPath, platform, arch)

  rmSync(stamp, { force: true })
  rmSync(output, { force: true })
  copyFileSync(builtPath, output)
  if (platform !== 'win32') {
    chmodSync(output, 0o755)
  }

  if (platform === 'linux') {
    try {
      glibcVerification.verifyLinuxGlibcFloor(output, {
        targetArch: arch,
        glibcFloor: glibcFloorProfile
      })
    } catch (error) {
      rmSync(output, { force: true })
      if (optional) {
        console.warn(
          `[native-build] skipping Linux ${crateName} above glibc floor: ${error instanceof Error ? error.message : String(error)}`
        )
        return null
      }
      throw error
    }
  }

  const outputSha = createHash('sha256').update(readFileSync(output)).digest('hex')
  writeFileSync(stamp, `${resolvedTargetLabel}:${fingerprint}:${outputSha}`)
  return output
}
