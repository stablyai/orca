import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MACOS_DEPLOYMENT_TARGET } from './posix/build-provider-exec.mjs'
import {
  findDynamicVcRuntimeImports,
  readPeImportedDllNames
} from './windows/windows-pe-imports.mjs'
import glibcVerification from './linux/verify-linux-glibc-floor.cjs'

const TARGETS = {
  darwin: { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' },
  win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
  linux: { x64: 'x86_64-unknown-linux-gnu', arm64: 'aarch64-unknown-linux-gnu' }
}

const LINUX_MUSL_TARGETS = {
  x64: 'x86_64-unknown-linux-musl',
  arm64: 'aarch64-unknown-linux-musl'
}

const FINGERPRINT_FILES = [
  'native/orca-sidecar/Cargo.toml',
  'native/orca-sidecar/Cargo.lock',
  'native/orca-sidecar/.cargo/config.toml',
  'native/orca-sidecar/src/canary.rs',
  'native/orca-sidecar/src/main.rs',
  'native/orca-sidecar/src/protocol.rs',
  'native/orca-sidecar/src/filter.rs',
  'native/orca-sidecar/src/linux_inotify.rs',
  'native/orca-sidecar/src/watcher.rs',
  'config/scripts/native-build/build-orca-sidecar.mjs'
]

function resolveLinuxMuslTarget(arch) {
  const muslTarget = LINUX_MUSL_TARGETS[arch]
  if (!muslTarget) {
    return null
  }
  const installed = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' })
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
  const add = spawnSync('rustup', ['target', 'add', muslTarget], { stdio: 'inherit' })
  return add.status === 0 ? muslTarget : null
}

export function orcaSidecarFingerprint(root, platform, arch) {
  const hash = createHash('sha256').update(`${platform}:${arch}`)
  for (const file of FINGERPRINT_FILES) {
    hash.update('\0').update(readFileSync(join(root, file)))
  }
  return hash.digest('hex')
}

export function buildOrcaSidecar(
  output,
  arch = process.arch,
  { platform = process.platform, optional = false } = {}
) {
  const root = resolve(import.meta.dirname, '../../..')
  const crateRoot = join(root, 'native', 'orca-sidecar')
  const outputDir = dirname(output)
  mkdirSync(outputDir, { recursive: true })

  const stamp = `${output}.sha256`
  const fingerprint = orcaSidecarFingerprint(root, platform, arch)
  if (existsSync(output) && existsSync(stamp) && readFileSync(stamp, 'utf8') === fingerprint) {
    return output
  }

  const cargoCheck = spawnSync('cargo', ['--version'], { stdio: 'ignore' })
  if (cargoCheck.status !== 0) {
    if (optional) {
      rmSync(output, { force: true })
      rmSync(stamp, { force: true })
      console.warn('[native-build] cargo not available; skipping optional orca-sidecar build')
      return null
    }
    throw new Error('cargo is required to build native/orca-sidecar')
  }

  // Prefer static musl on Linux so the standalone binary has zero glibc floor dependency.
  const muslTarget =
    platform === 'linux' && arch === process.arch ? resolveLinuxMuslTarget(arch) : null
  const target = muslTarget ?? (arch === process.arch ? null : (TARGETS[platform]?.[arch] ?? null))
  const manifestPath = join(crateRoot, 'Cargo.toml')
  const targetDir = join(crateRoot, 'target')
  const env = {
    ...process.env,
    ...(platform === 'darwin' ? { MACOSX_DEPLOYMENT_TARGET: MACOS_DEPLOYMENT_TARGET } : {}),
    ...(muslTarget
      ? {
          RUSTFLAGS: [process.env.RUSTFLAGS, '-C target-feature=+crt-static']
            .filter(Boolean)
            .join(' ')
        }
      : {})
  }
  const args = [
    'build',
    '--release',
    '--locked',
    '--manifest-path',
    manifestPath,
    '--target-dir',
    targetDir,
    ...(target ? ['--target', target] : [])
  ]
  const res = spawnSync('cargo', args, { cwd: crateRoot, env, stdio: 'inherit' })
  if (res.status !== 0) {
    if (optional) {
      rmSync(output, { force: true })
      rmSync(stamp, { force: true })
      console.warn('[native-build] orca-sidecar build failed; falling back to Node watcher')
      return null
    }
    throw new Error(`orca-sidecar cargo build failed with status ${res.status ?? 1}`)
  }

  const binName = platform === 'win32' ? 'orca-sidecar.exe' : 'orca-sidecar'
  const builtPath = join(targetDir, ...(target ? [target] : []), 'release', binName)

  if (platform === 'win32') {
    const vcImports = findDynamicVcRuntimeImports(readPeImportedDllNames(readFileSync(builtPath)))
    if (vcImports.length > 0) {
      throw new Error(
        `orca-sidecar.exe imports ${vcImports.join(', ')}; static CRT is required (.cargo/config.toml).`
      )
    }
  }

  rmSync(stamp, { force: true })
  copyFileSync(builtPath, output)
  if (platform !== 'win32') {
    chmodSync(output, 0o755)
  }

  if (platform === 'linux') {
    try {
      glibcVerification.verifyLinuxGlibcFloor(outputDir, { targetArch: arch })
    } catch (error) {
      rmSync(output, { force: true })
      if (optional) {
        console.warn(
          `[native-build] skipping Linux orca-sidecar above glibc floor: ${error instanceof Error ? error.message : String(error)}`
        )
        return null
      }
      throw error
    }
  }

  writeFileSync(stamp, fingerprint)
  return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const binName = process.platform === 'win32' ? 'orca-sidecar.exe' : 'orca-sidecar'
  buildOrcaSidecar(resolve('native/orca-sidecar/.build', process.arch, binName))
}
