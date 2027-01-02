const { execFileSync } = require('node:child_process')
const {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync
} = require('node:fs')
const { basename, dirname, join, resolve } = require('node:path')
const { createRequire } = require('node:module')
const {
  PE_MACHINE,
  readPeMachine
} = require('./scripts/native-build/windows/windows-pe-machine.cjs')
const { adoptPackagedNativeBuildEntries } = require('./packaged-native-build-entries.cjs')
const { runtimePackageExcludeFilter } = require('./packaged-windows-only-runtime-files.cjs')
const { missingTranscribeCppPackages } = require('./packaged-transcribe-cpp.cjs')
const {
  JS_MODULE_FILE_RE,
  isPackagedExternalSpecifier,
  packageNameFromSpecifier,
  prunedRuntimeModuleReferences,
  snapshotRuntimeModulePaths
} = require('./packaged-runtime-module-references.cjs')
const {
  missingBareImports
} = require('./scripts/runtime-verification/packaged-main/packaged-main-bare-imports.cjs')
const {
  NATIVE_BUILD_PACKAGES,
  TRANSIENT_NATIVE_BUILD_ENTRY_FILTER
} = require('./scripts/native-build/node-addons/native-build-entry.cjs')

const projectDir = resolve(__dirname, '..')
const requireFromProject = createRequire(join(projectDir, 'package.json'))

const PACKAGED_RUNTIME_PACKAGE_ROOTS = [
  '@anthropic-ai/claude-agent-sdk',
  '@orca/process-host',
  '@parcel/watcher',
  'i18next',
  'jsonc-parser',
  'node-pty',
  'smol-toml',
  'ssh2',
  'tweetnacl',
  'undici',
  'ws',
  'yaml',
  'zod'
]
// serve-sim drives iOS Simulator; its Mach-O addon fails Windows PE signing.
const DARWIN_PACKAGED_RUNTIME_PACKAGE_ROOTS = ['serve-sim']
/** The compiled binary each workspace Windows addon loads, relative to its package. */
const WORKSPACE_WINDOWS_ADDON_BINARIES = [
  ['@orca/windows-notifications', 'build/Release/orca_windows_notifications.node'],
  ['@orca/windows-power', 'build/Release/orca_windows_power.node'],
  ['@orca/windows-registry', 'build/Release/orca_windows_registry.node'],
  ['@orca/windows-security', 'build/Release/orca_windows_security.node']
]
const WINDOWS_PACKAGED_RUNTIME_PACKAGE_ROOTS = [
  '@vscode/windows-process-tree',
  '@orca/windows-notifications',
  '@orca/windows-power',
  '@orca/windows-registry',
  '@orca/windows-security'
]

const NODE_PTY_PREBUILD_PREFIX_BY_PLATFORM = {
  darwin: 'darwin-',
  linux: 'linux-',
  win32: 'win32-'
}
const NODE_PTY_CONPTY_RUNTIME_FILES = ['conpty.dll', 'OpenConsole.exe']
const PARCEL_WATCHER_PLATFORM_PREFIX_BY_PLATFORM = {
  darwin: 'watcher-darwin',
  linux: 'watcher-linux',
  win32: 'watcher-win32'
}
const ELECTRON_ARCHITECTURE_BY_ENUM = {
  0: 'ia32',
  1: 'x64',
  2: 'arm',
  3: 'arm64',
  4: 'universal'
}
const PACKAGED_NATIVE_ARCHITECTURES = new Set(['ia32', 'x64', 'arm', 'arm64'])
const PACKAGED_MAIN_REQUIRED_FILES = [
  'out/main/index.js',
  'out/main/agent-hooks/installation/managed-agent-hook-controls.js'
]
const PACKAGED_MAIN_SOURCE_RE = /^out\/main\/.+\.js$/
const TYPE_DECLARATION_ARTIFACT_RE = /\.d\.(?:c|m)?ts(?:\.map)?$/
const JS_SOURCE_MAP_ARTIFACT_RE = /\.(?:c|m)?js\.map$/
const NATIVE_DEBUG_AND_LINK_ARTIFACT_RE = /\.(?:pdb|lib|exp|iobj|ipdb|obj)$/i
// Published addons ship these too; their deep paths pass Windows' 260 limit and block updates (#13924).
const MSBUILD_STATE_ARTIFACT_RE =
  /\.(?:tlog|lastbuildstate|lastcodeanalysissucceeded|recipe|sln|vcxproj(?:\.filters)?)$/i
const MSBUILD_CONFIGURATION_DIRS = new Set(['Release', 'Debug'])
const CLAUDE_AGENT_SDK_UNUSED_ENTRIES = [
  join('@anthropic-ai', 'claude-agent-sdk', 'browser-sdk.js'),
  join('@anthropic-ai', 'claude-agent-sdk', 'bridge.mjs'),
  join('@anthropic-ai', 'claude-agent-sdk', 'core.mjs'),
  join('@anthropic-ai', 'claude-agent-sdk', 'extractFromBunfs.js'),
  join('@anthropic-ai', 'claude-agent-sdk', 'testing.mjs')
]
// Package entry points prunePackagedBuildOnlyArtifacts deletes on purpose; the import guard skips them.
const PRUNED_UNUSED_RUNTIME_ENTRIES = [...CLAUDE_AGENT_SDK_UNUSED_ENTRIES]

function findPackageRootJsonPath(packageName, startDir) {
  let dir = startDir
  let firstFound = null
  // Why: nested markers (hono's dist/cjs {"type":"commonjs"}, or an exports './*' wildcard
  // mapping <pkg>/package.json onto one) must not shadow the root; only a matching name
  // proves it. Never climb out of the package's node_modules.
  while (dir !== dirname(dir) && basename(dir) !== 'node_modules') {
    const packageJsonPath = join(dir, 'package.json')
    if (existsSync(packageJsonPath)) {
      try {
        if (JSON.parse(readFileSync(packageJsonPath, 'utf8')).name === packageName) {
          return packageJsonPath
        }
      } catch {
        // An unreadable package.json cannot prove the root; keep climbing.
      }
      firstFound ??= packageJsonPath
    }
    dir = dirname(dir)
  }
  return firstFound
}

function resolvePackageJsonPath(packageName, fromDir = projectDir) {
  const nested = join(fromDir, 'node_modules', packageName, 'package.json')
  if (existsSync(nested)) {
    return nested
  }
  // serve-sim exports middleware/state but no root; resolve package.json directly instead of require.resolve("serve-sim").
  if (packageName === 'serve-sim') {
    const direct = join(projectDir, 'node_modules', 'serve-sim', 'package.json')
    if (existsSync(direct)) {
      return direct
    }
  }
  let startDir
  try {
    startDir = dirname(
      requireFromProject.resolve(`${packageName}/package.json`, { paths: [fromDir] })
    )
  } catch {
    try {
      startDir = dirname(requireFromProject.resolve(packageName, { paths: [fromDir] }))
    } catch {
      throw new Error(`Could not resolve package ${packageName} from ${fromDir}`)
    }
  }
  const packageJsonPath = findPackageRootJsonPath(packageName, startDir)
  if (!packageJsonPath) {
    throw new Error(`Could not find package.json for ${packageName}`)
  }
  return packageJsonPath
}

function readPackage(packageName, fromDir = projectDir) {
  const packageJsonPath = resolvePackageJsonPath(packageName, fromDir)
  const packageDir = realpathSync(dirname(packageJsonPath))
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  return {
    name: packageJson.name ?? packageName,
    packageDir,
    dependencies: Object.keys(packageJson.dependencies ?? {})
  }
}

function isKnownOmittedServeSimDependency(packageName, fromDir) {
  if (packageName !== 'inspect-webkit') {
    return false
  }
  const serveSimPackageJsonPath = join(projectDir, 'node_modules', 'serve-sim', 'package.json')
  if (!existsSync(serveSimPackageJsonPath)) {
    return false
  }
  try {
    return realpathSync(fromDir) === realpathSync(dirname(serveSimPackageJsonPath))
  } catch {
    return false
  }
}

function collectPackagedRuntimePackages(electronPlatformName = process.platform) {
  const packages = new Map()
  const visit = (packageName, fromDir = projectDir) => {
    if (packageName === 'electron' || packages.has(packageName)) {
      return
    }

    let packageInfo
    try {
      packageInfo = readPackage(packageName, fromDir)
    } catch (error) {
      // Allow only known omitted serve-sim inspect-webkit dependency; other broken closures still fail packaging.
      if (isKnownOmittedServeSimDependency(packageName, fromDir)) {
        return
      }
      throw error
    }
    if (packages.has(packageInfo.name)) {
      return
    }
    packages.set(packageInfo.name, packageInfo.packageDir)

    for (const dependencyName of packageInfo.dependencies) {
      visit(dependencyName, packageInfo.packageDir)
    }
  }

  // Why: cross-builds must select native dependencies from the artifact target, not the build host.
  const packageRoots = [
    ...PACKAGED_RUNTIME_PACKAGE_ROOTS,
    ...(electronPlatformName === 'darwin' ? DARWIN_PACKAGED_RUNTIME_PACKAGE_ROOTS : []),
    ...(electronPlatformName === 'win32' ? WINDOWS_PACKAGED_RUNTIME_PACKAGE_ROOTS : [])
  ]
  for (const packageName of packageRoots) {
    visit(packageName)
  }

  // @parcel/watcher loads native optional subpackages absent from dependency traversal; include installed target variants, then afterPack prunes foreign binaries.
  const parcelWatcherDir = packages.get('@parcel/watcher')
  if (parcelWatcherDir) {
    const parcelWatcherPackage = JSON.parse(
      readFileSync(join(parcelWatcherDir, 'package.json'), 'utf8')
    )
    for (const optionalName of Object.keys(parcelWatcherPackage.optionalDependencies ?? {})) {
      try {
        visit(optionalName)
      } catch {
        // Optional platform subpackage is not installed for this build; skip it.
      }
    }
  }

  return [...packages.entries()].sort(([left], [right]) => left.localeCompare(right))
}

function createPackagedRuntimeNodeModuleResources(electronPlatformName = process.platform) {
  return collectPackagedRuntimePackages(electronPlatformName).map(([packageName, packageDir]) => {
    const filter = [
      ...(packageName === '@orca/process-host' ? ['package.json', 'dist/**/*'] : []),
      // Why: another worktree can rename these away mid-copy, failing the walk with ENOENT.
      ...(NATIVE_BUILD_PACKAGES[packageName] ? TRANSIENT_NATIVE_BUILD_ENTRY_FILTER : []),
      ...runtimePackageExcludeFilter(packageName, electronPlatformName)
    ]
    return {
      from: packageDir,
      to: join('node_modules', ...packageName.split('/')),
      ...(filter.length > 0 ? { filter } : {})
    }
  })
}

function listProcessHostModules(directory, extension, prefix = '') {
  if (!existsSync(directory)) {
    return []
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = `${prefix}${entry.name}`
    if (entry.isDirectory()) {
      return entry.name === '__fixtures__'
        ? []
        : listProcessHostModules(join(directory, entry.name), extension, `${relativePath}/`)
    }
    return entry.name.endsWith(extension) && !entry.name.endsWith(`.test${extension}`)
      ? [relativePath.slice(0, -extension.length)]
      : []
  })
}

// Resource filters copy dist as-is; assert complete/current process-host emission matching package tsconfig.
function assertProcessHostOutputBuilt(packageDir = readPackage('@orca/process-host').packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  const publicTargets = [
    manifest.main,
    ...Object.values(manifest.exports ?? {}).map((target) =>
      typeof target === 'string' ? target : target?.default
    )
  ].filter((target) => typeof target === 'string')
  const sources = listProcessHostModules(join(packageDir, 'src'), '.ts')
  const sourceSet = new Set(sources)
  const missing = [
    ...new Set([...publicTargets, ...sources.map((module) => `./dist/${module}.js`)])
  ].filter((target) => !existsSync(join(packageDir, target)))
  const stale = listProcessHostModules(join(packageDir, 'dist'), '.js')
    .filter((module) => !sourceSet.has(module))
    .map((module) => `./dist/${module}.js`)
  if (missing.length > 0 || stale.length > 0) {
    throw new Error(
      `@orca/process-host output in ${packageDir} does not match its source ` +
        `(missing: ${missing.join(', ') || 'none'}; stale: ${stale.join(', ') || 'none'}). ` +
        'Run `pnpm build:packages` before packaging.'
    )
  }
}

function normalizeAsarEntryPath(entry) {
  return entry.replace(/\\/g, '/').replace(/^\/+/, '')
}

function findAsarEntry(entries, expectedPath) {
  return entries.find((entry) => normalizeAsarEntryPath(entry) === expectedPath)
}

function verifyPackagedMainRuntimeDeps(resourcesDir, asar = require('@electron/asar')) {
  const asarPath = join(resourcesDir, 'app.asar')
  if (!existsSync(asarPath)) {
    return
  }

  const entries = asar.listPackage(asarPath)
  for (const file of PACKAGED_MAIN_REQUIRED_FILES) {
    if (!findAsarEntry(entries, file)) {
      throw new Error(`Packaged main file ${file} was not found in ${asarPath}`)
    }
  }

  const missing = new Set()
  // Scan every emitted main chunk: shared bare imports can move out of entry files during bundling.
  for (const entry of entries) {
    if (!PACKAGED_MAIN_SOURCE_RE.test(normalizeAsarEntryPath(entry))) {
      continue
    }

    // Why: @electron/asar lists entries with host separators; Windows returns
    // backslashes, and extractFile expects that same host-style path.
    const internalPath = entry.replace(/^[\\/]+/, '')
    const source = asar.extractFile(asarPath, internalPath).toString('utf8')
    const isMissing = (specifier) =>
      isPackagedExternalSpecifier(specifier) &&
      !existsSync(
        join(resourcesDir, 'node_modules', ...packageNameFromSpecifier(specifier).split('/'))
      )
    for (const specifier of missingBareImports(source, internalPath, isMissing)) {
      missing.add(packageNameFromSpecifier(specifier))
    }
  }

  if (missing.size > 0) {
    throw new Error(
      `Packaged main bundle has bare runtime imports without copied node_modules: ${[
        ...missing
      ].join(', ')}`
    )
  }
}

function normalizeNodePtyWindowsArch(electronArch) {
  const architecture = normalizeElectronArchitecture(electronArch)
  if (architecture !== 'x64' && architecture !== 'arm64') {
    throw new Error(`Unsupported packaged node-pty Windows architecture: ${architecture}`)
  }
  return architecture
}

function normalizeElectronArchitecture(electronArch) {
  const architecture =
    typeof electronArch === 'number'
      ? ELECTRON_ARCHITECTURE_BY_ENUM[electronArch]
      : electronArch === 'armv7l'
        ? 'arm'
        : electronArch
  if (!PACKAGED_NATIVE_ARCHITECTURES.has(architecture)) {
    throw new Error(`Unsupported packaged runtime architecture: ${String(electronArch)}`)
  }
  return architecture
}

function pruneNodePtyNativeDirectories(directory, platformPrefix, electronArch, allowsSuffix) {
  if (!existsSync(directory)) {
    return
  }
  const architecture = normalizeElectronArchitecture(electronArch)
  const targetPrefix = `${platformPrefix}${architecture}`
  const platformPrefixes = Object.values(NODE_PTY_PREBUILD_PREFIX_BY_PLATFORM)
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !platformPrefixes.some((prefix) => entry.name.startsWith(prefix))) {
      continue
    }
    const matchesTarget =
      entry.name.startsWith(platformPrefix) &&
      (entry.name === targetPrefix || (allowsSuffix && entry.name.startsWith(`${targetPrefix}-`)))
    if (!matchesTarget) {
      rmSync(join(directory, entry.name), { recursive: true, force: true })
    }
  }
}

function findNodePtyConptySourceDir(nodePtyDir, windowsArch) {
  const conptyRoot = join(nodePtyDir, 'third_party', 'conpty')
  if (!existsSync(conptyRoot)) {
    throw new Error(`Packaged node-pty is missing ${conptyRoot}`)
  }
  for (const entry of readdirSync(conptyRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const sourceDir = join(conptyRoot, entry.name, `win10-${windowsArch}`)
    if (existsSync(sourceDir)) {
      return sourceDir
    }
  }
  throw new Error(`Packaged node-pty has no ConPTY payload for win10-${windowsArch}`)
}

function ensurePackagedNodePtyConptyRuntime(nodePtyDir, electronArch) {
  const releaseDir = join(nodePtyDir, 'build', 'Release')
  if (!existsSync(join(releaseDir, 'conpty.node'))) {
    return
  }

  const runtimeDir = join(releaseDir, 'conpty')
  const missingRuntimeFiles = NODE_PTY_CONPTY_RUNTIME_FILES.filter(
    (filename) => !existsSync(join(runtimeDir, filename))
  )
  if (missingRuntimeFiles.length === 0) {
    return
  }

  const windowsArch = normalizeNodePtyWindowsArch(electronArch)
  const sourceDir = findNodePtyConptySourceDir(nodePtyDir, windowsArch)
  mkdirSync(runtimeDir, { recursive: true })
  for (const filename of missingRuntimeFiles) {
    const sourceFile = join(sourceDir, filename)
    if (!existsSync(sourceFile)) {
      throw new Error(`Packaged node-pty is missing ${sourceFile}`)
    }
    // Why: node-pty's Windows addon loads conpty.dll relative to conpty.node,
    // but its install script can run before electron-builder gathers resources.
    copyFileSync(sourceFile, join(runtimeDir, filename))
  }
}

/** Whether node-pty's source build holds a conpty.node the `electronArch` slice could load. */
function conptyTargetsArch(nodePtyDir, electronArch) {
  const releaseAddon = join(nodePtyDir, 'build', 'Release', 'conpty.node')
  if (!existsSync(releaseAddon)) {
    return false
  }
  // Null (not a PE) counts as unloadable, so a truncated or quarantined build keeps the fallback.
  return readPeMachine(releaseAddon) === PE_MACHINE[normalizeNodePtyWindowsArch(electronArch)]
}

const ELF_MACHINE_BY_ARCH = { x64: 0x3e, arm64: 0xb7 }
const DARWIN_LIPO_ARCH_BY_ARCH = { x64: 'x86_64', arm64: 'arm64' }

/** Whether a compiled Unix node-pty addon matches the target slice architecture. */
function unixPtyAddonMatchesArch(addonPath, electronPlatformName, architecture) {
  if (!existsSync(addonPath)) {
    return false
  }
  if (electronPlatformName === 'darwin') {
    const expected = DARWIN_LIPO_ARCH_BY_ARCH[architecture]
    if (!expected) {
      return false
    }
    try {
      const archs = execFileSync('/usr/bin/lipo', ['-archs', addonPath], { encoding: 'utf8' })
        .trim()
        .split(/\s+/)
      return archs.includes(expected)
    } catch {
      return false
    }
  }
  if (electronPlatformName === 'linux') {
    const expected = ELF_MACHINE_BY_ARCH[architecture]
    if (!expected) {
      return false
    }
    const fd = openSync(addonPath, 'r')
    try {
      const header = Buffer.alloc(20)
      if (readSync(fd, header, 0, 20, 0) < 20) {
        return false
      }
      if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
        return false
      }
      // Require 64-bit ELF (ELFCLASS64) and a loadable object type (ET_DYN for .node, ET_EXEC/ET_DYN otherwise).
      if (header[4] !== 2) {
        return false
      }
      const isBigEndian = header[5] === 2
      const type = isBigEndian ? header.readUInt16BE(16) : header.readUInt16LE(16)
      const isValidType = addonPath.endsWith('.node') ? type === 3 : type === 2 || type === 3
      if (!isValidType) {
        return false
      }
      const machine = isBigEndian ? header.readUInt16BE(18) : header.readUInt16LE(18)
      return machine === expected
    } finally {
      closeSync(fd)
    }
  }
  return false
}

function prunePackagedNodePty(resourcesDir, electronPlatformName, electronArch) {
  const nodePtyDir = join(resourcesDir, 'node_modules', 'node-pty')
  if (!existsSync(nodePtyDir)) {
    return
  }
  const architecture = normalizeElectronArchitecture(electronArch)
  const hasVerifiedRelease =
    electronPlatformName === 'win32'
      ? conptyTargetsArch(nodePtyDir, architecture)
      : unixPtyAddonMatchesArch(
          join(nodePtyDir, 'build', 'Release', 'pty.node'),
          electronPlatformName,
          architecture
        ) &&
        (electronPlatformName !== 'darwin' ||
          unixPtyAddonMatchesArch(
            join(nodePtyDir, 'build', 'Release', 'spawn-helper'),
            electronPlatformName,
            architecture
          ))

  // Remove only conpty.node/pdb fallbacks when PE machine proves source addon matches target, preventing silent fallback to unpatched teardown.
  // Keep other prebuilds: source builds omit console-list/winpty binaries, needed for membership probing and Windows <18309.
  // Host/target arch equality is insufficient: foreign or cross-built build/Release contents can differ from host architecture.
  if (electronPlatformName === 'win32' && hasVerifiedRelease) {
    const prebuildDir = join(nodePtyDir, 'prebuilds', `win32-${architecture}`)
    for (const staleFallback of ['conpty.node', 'conpty.pdb']) {
      rmSync(join(prebuildDir, staleFallback), { force: true })
    }
    // build/Release/conpty carries the active ConPTY runtime; prebuilds/.../conpty is a duplicate.
    rmSync(join(prebuildDir, 'conpty'), { recursive: true, force: true })
  }

  const allowedPrebuildPrefix = NODE_PTY_PREBUILD_PREFIX_BY_PLATFORM[electronPlatformName]
  if (allowedPrebuildPrefix) {
    pruneNodePtyNativeDirectories(
      join(nodePtyDir, 'prebuilds'),
      allowedPrebuildPrefix,
      electronArch,
      false
    )
    // Why: sequential cross-arch rebuilds accumulate ABI-tagged outputs here.
    pruneNodePtyNativeDirectories(
      join(nodePtyDir, 'bin'),
      allowedPrebuildPrefix,
      electronArch,
      true
    )
  }

  if (electronPlatformName === 'win32') {
    ensurePackagedNodePtyConptyRuntime(nodePtyDir, electronArch)
  } else if (hasVerifiedRelease) {
    // build/Release/pty.node matches the target slice and loads ahead of prebuilds/ and bin/ on Unix.
    rmSync(join(nodePtyDir, 'prebuilds'), { recursive: true, force: true })
    rmSync(join(nodePtyDir, 'bin'), { recursive: true, force: true })
  }
  const nodePtyBuildDir = join(nodePtyDir, 'build')
  if (existsSync(nodePtyBuildDir)) {
    // Remove node-gyp intermediates (obj.target/*.o, .deps, Makefile, config.gypi, *.mk);
    // only drop build/Debug once build/Release is verified for the target platform/arch.
    const keepBuildDirs = hasVerifiedRelease ? new Set(['Release']) : new Set(['Release', 'Debug'])
    for (const keepDir of keepBuildDirs) {
      rmSync(join(nodePtyBuildDir, keepDir, 'obj.target'), { recursive: true, force: true })
      rmSync(join(nodePtyBuildDir, keepDir, '.deps'), { recursive: true, force: true })
    }
    for (const entry of readdirSync(nodePtyBuildDir)) {
      if (!keepBuildDirs.has(entry)) {
        rmSync(join(nodePtyBuildDir, entry), { recursive: true, force: true })
      }
    }
  }
  // Why: node-pty resolves runtime binaries from build/Release or prebuilds/<platform>-<arch>,
  // never from third_party/conpty (copied into build/Release/conpty above on win32), deps/winpty, or src.
  rmSync(join(nodePtyDir, 'third_party', 'conpty'), { recursive: true, force: true })
  rmSync(join(nodePtyDir, 'deps', 'winpty'), { recursive: true, force: true })
  rmSync(join(nodePtyDir, 'src'), { recursive: true, force: true })
  const lib = join(nodePtyDir, 'lib')
  if (existsSync(lib)) {
    pruneMatchingFiles(lib, (filename) => filename.endsWith('.test.js'))
  }
}

function prunePackagedParcelWatcher(resourcesDir, electronPlatformName, electronArch) {
  const parcelDir = join(resourcesDir, 'node_modules', '@parcel')
  if (!existsSync(parcelDir)) {
    return
  }

  // install:release fetches all CPUs; keep watcher core and only this target’s native variants.
  const keepPrefix = PARCEL_WATCHER_PLATFORM_PREFIX_BY_PLATFORM[electronPlatformName]
  const architecture = normalizeElectronArchitecture(electronArch)
  const targetPrefix = keepPrefix ? `${keepPrefix}-${architecture}` : null
  for (const entry of readdirSync(parcelDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'watcher') {
      continue
    }
    // Why: only ever prune the watcher's own platform subpackages. Guards against
    // nuking an unrelated @parcel/* runtime dep if one is added to the roots later.
    if (!entry.name.startsWith('watcher-')) {
      continue
    }
    if (
      keepPrefix &&
      entry.name.startsWith(keepPrefix) &&
      (entry.name === targetPrefix || entry.name.startsWith(`${targetPrefix}-`))
    ) {
      continue
    }
    rmSync(join(parcelDir, entry.name), { recursive: true, force: true })
  }
}

// Declarations, maps, and Windows MSVC debug/link/object/build-state files are never loaded at runtime.
function isPrunableTypeOrSourceMapArtifact(filename) {
  return (
    TYPE_DECLARATION_ARTIFACT_RE.test(filename) ||
    JS_SOURCE_MAP_ARTIFACT_RE.test(filename) ||
    NATIVE_DEBUG_AND_LINK_ARTIFACT_RE.test(filename) ||
    MSBUILD_STATE_ARTIFACT_RE.test(filename)
  )
}

// File-deletion passes commute; one traversal avoids seconds of redundant walks.
function prunePackagedRuntimeTypeAndSourceMapArtifacts(resourcesDir) {
  const nodeModulesDir = join(resourcesDir, 'node_modules')
  if (!existsSync(nodeModulesDir)) {
    return
  }
  pruneMatchingFiles(nodeModulesDir, isPrunableTypeOrSourceMapArtifact)
}

function prunePackagedZodSources(resourcesDir) {
  // Why: Zod's src tree is TypeScript source only selected by the @zod/source
  // condition; packaged runtime import/require paths resolve to built JS.
  rmSync(join(resourcesDir, 'node_modules', 'zod', 'src'), { recursive: true, force: true })
}

function prunePackagedBuildOnlyArtifacts(resourcesDir) {
  const nodeModulesDir = join(resourcesDir, 'node_modules')
  rmSync(join(nodeModulesDir, 'undici', 'docs'), { recursive: true, force: true })
  // koffi loads @koromix/koffi-<platform>-<arch> at runtime; its C++ sources, vendor libs, docs, and build tool are compile-only.
  const koffiDir = join(nodeModulesDir, 'koffi')
  if (existsSync(koffiDir)) {
    for (const entry of ['doc', 'lib', 'vendor', 'cnoke.cjs']) {
      rmSync(join(koffiDir, entry), { recursive: true, force: true })
    }
    // Why keep the JS: src/koffi/index.js imports its static addon loader from this C++ source dir.
    const koffiSourceDir = join(koffiDir, 'src', 'koffi', 'src')
    for (const entry of existsSync(koffiSourceDir) ? readdirSync(koffiSourceDir) : []) {
      if (!JS_MODULE_FILE_RE.test(entry)) {
        rmSync(join(koffiSourceDir, entry), { recursive: true, force: true })
      }
    }
  }
  // node-addon-api contains only C++ headers for node-gyp builds; sonner (serve-sim React UI dep) is never loaded in Node.
  rmSync(join(nodeModulesDir, 'node-addon-api'), { recursive: true, force: true })
  rmSync(join(nodeModulesDir, 'sonner'), { recursive: true, force: true })
  // yaml/browser is browser-only.
  rmSync(join(nodeModulesDir, 'yaml', 'browser'), { recursive: true, force: true })
  // ssh2 native crypto C++ source, tests, and README are compile-only/docs.
  rmSync(join(nodeModulesDir, 'ssh2', 'lib', 'protocol', 'crypto', 'src'), {
    recursive: true,
    force: true
  })
  rmSync(join(nodeModulesDir, 'ssh2', 'test'), { recursive: true, force: true })
  rmSync(join(nodeModulesDir, 'ssh2', 'README.md'), { force: true })
  // Desktop runtime only imports the root sdk.mjs export; browser/bridge/core/extract subpaths and core-*.mjs chunks are unused.
  for (const unusedEntry of CLAUDE_AGENT_SDK_UNUSED_ENTRIES) {
    rmSync(join(nodeModulesDir, unusedEntry), { force: true })
  }
  const claudeSdkDir = join(nodeModulesDir, '@anthropic-ai', 'claude-agent-sdk')
  if (existsSync(claudeSdkDir)) {
    for (const entry of readdirSync(claudeSdkDir)) {
      if (/^core-.*\.mjs$/.test(entry)) {
        rmSync(join(claudeSdkDir, entry), { force: true })
      }
    }
  }
  // i18next Node exports resolve to dist/cjs and dist/esm; UMD and root bundles are browser-only.
  const i18nextDir = join(nodeModulesDir, 'i18next')
  if (existsSync(i18nextDir)) {
    for (const entry of [join('dist', 'umd'), 'i18next.js', 'i18next.min.js', 'typescript']) {
      rmSync(join(i18nextDir, entry), { recursive: true, force: true })
    }
  }
  // serve-sim Swift/Obj-C build sources and tests are compile-only (keep src/ for ./state export).
  const serveSimDir = join(nodeModulesDir, 'serve-sim')
  if (existsSync(serveSimDir)) {
    for (const entry of ['Sources', 'Tests', 'scripts', 'Package.swift']) {
      rmSync(join(serveSimDir, entry), { recursive: true, force: true })
    }
  }
}

const RELATIVE_MODULE_LOAD_RE = /\b(?:require|import)\(\s*['"](\.[^'"]+)['"]\s*\)/g

function collectJsFiles(directory, acc = []) {
  if (!existsSync(directory)) {
    return acc
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      collectJsFiles(entryPath, acc)
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      acc.push(resolve(entryPath))
    }
  }
  return acc
}

function removeEmptyDirs(directory) {
  if (!existsSync(directory)) {
    return false
  }
  let hasEntries = false
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!removeEmptyDirs(entryPath)) {
        rmSync(entryPath, { recursive: true, force: true })
      } else {
        hasEntries = true
      }
    } else {
      hasEntries = true
    }
  }
  return hasEntries
}

/** Prune tsc-emitted out/shared/*.js files unreachable from unpacked CLI/main entries and
 * shared *-worker-entry.js files, which plain-Node clients spawn by path (#71406). */
function prunePackagedUnusedSharedFiles(resourcesDir) {
  const unpackedOutDir = join(resourcesDir, 'app.asar.unpacked', 'out')
  const sharedDir = join(unpackedOutDir, 'shared')
  if (!existsSync(sharedDir)) {
    return
  }
  const sharedFiles = collectJsFiles(sharedDir)
  const pending = [
    ...collectJsFiles(join(unpackedOutDir, 'cli')),
    ...collectJsFiles(join(unpackedOutDir, 'main')),
    ...sharedFiles.filter((file) => file.endsWith('-worker-entry.js'))
  ]
  const visited = new Set()
  while (pending.length > 0) {
    const file = pending.pop()
    if (visited.has(file)) {
      continue
    }
    visited.add(file)
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(RELATIVE_MODULE_LOAD_RE)) {
      const base = resolve(dirname(file), match[1])
      for (const candidate of [base, `${base}.js`, join(base, 'index.js')]) {
        if (existsSync(candidate) && candidate.endsWith('.js')) {
          if (!visited.has(candidate)) {
            pending.push(candidate)
          }
          break
        }
      }
    }
  }
  for (const sharedFile of sharedFiles) {
    if (!visited.has(sharedFile)) {
      rmSync(sharedFile, { force: true })
    }
  }
  removeEmptyDirs(sharedDir)
}

// Fail missing target natives: electron-builder only warns for absent extraResources and could ship host-only installs as foreign slices.
function assertPackagedNativeVariantsInstalled(electronPlatformName, electronArch) {
  const architecture = normalizeElectronArchitecture(electronArch)
  const nodeModulesDir = join(projectDir, 'node_modules')
  const isInstalled = (name) => existsSync(join(nodeModulesDir, name, 'package.json'))
  const missing = []

  missing.push(...missingTranscribeCppPackages(readPackage, electronPlatformName, architecture))

  // Why prefix, not equality: linux variants carry a libc suffix (watcher-linux-x64-glibc),
  // mirroring what prunePackagedParcelWatcher keeps.
  const watcherPrefix = `watcher-${electronPlatformName}-${architecture}`
  const parcelDir = join(nodeModulesDir, '@parcel')
  if (isInstalled('@parcel/watcher')) {
    const watcherOptionalDependencies = Object.keys(
      JSON.parse(readFileSync(join(parcelDir, 'watcher', 'package.json'), 'utf8'))
        .optionalDependencies ?? {}
    )
    const expectedVariants = watcherOptionalDependencies.filter((name) =>
      name.startsWith(`@parcel/${watcherPrefix}`)
    )
    // Why not withFileTypes: pnpm links the variants, so isDirectory() is false for them.
    const hasVariant = readdirSync(parcelDir).some(
      (name) => name.startsWith(watcherPrefix) && isInstalled(`@parcel/${name}`)
    )
    if (expectedVariants.length > 0 && !hasVariant) {
      missing.push(...expectedVariants)
    }
  }

  // Why one package: @vscode/windows-process-tree is the only os: win32 npm addon;
  // the @orca/windows-* addons are workspace links present on every host, so their presence proves nothing.
  const missingWindowsAddons = []
  if (electronPlatformName === 'win32' && !isInstalled('@vscode/windows-process-tree')) {
    missingWindowsAddons.push('@vscode/windows-process-tree')
  }
  // Check actual target binary, not universal workspace link, or packaged secure-file/orcad failures appear only at runtime.
  if (electronPlatformName === 'win32') {
    for (const [name, binary] of WORKSPACE_WINDOWS_ADDON_BINARIES) {
      const addon = join(nodeModulesDir, name, binary)
      if (!existsSync(addon) || readPeMachine(addon) !== PE_MACHINE[architecture]) {
        missingWindowsAddons.push(`${name} (${binary} for ${architecture})`)
      }
    }
  }

  if (missing.length === 0 && missingWindowsAddons.length === 0) {
    return
  }
  // install:release widens CPUs only; non-Windows hosts cannot supply the os:win32 addon, which Windows rebuild compiles.
  const remedies = []
  if (missing.length > 0) {
    remedies.push('Run pnpm install:release to install another architecture.')
  }
  if (missingWindowsAddons.length > 0) {
    remedies.push(
      'Windows packaging requires a Windows host: the Windows addons are installed only where ' +
        'os: win32 matches and compiled only by the Windows-only rebuild.'
    )
  }
  throw new Error(
    `Packaging ${electronPlatformName}/${architecture} requires native variants that are not installed: ` +
      `${[...new Set([...missing, ...missingWindowsAddons])].sort().join(', ')}. ${remedies.join(' ')}`
  )
}

function prunePackagedRuntimeNodeModules(resourcesDir, electronPlatformName, electronArch) {
  const architecture = normalizeElectronArchitecture(electronArch)
  const nodeModulesDir = join(resourcesDir, 'node_modules')
  const pathsBeforePrune = existsSync(nodeModulesDir)
    ? snapshotRuntimeModulePaths(nodeModulesDir)
    : null
  // Before the node-pty prune, which judges build/Release.
  adoptPackagedNativeBuildEntries(resourcesDir, electronPlatformName, architecture)
  prunePackagedNodePty(resourcesDir, electronPlatformName, architecture)
  prunePackagedParcelWatcher(resourcesDir, electronPlatformName, architecture)
  // Why before the filename walk: zod/src is deleted wholesale, so walking it first is wasted work.
  prunePackagedZodSources(resourcesDir)
  prunePackagedBuildOnlyArtifacts(resourcesDir)
  prunePackagedRuntimeTypeAndSourceMapArtifacts(resourcesDir)
  // Why: a prune that deletes a file some entry point imports ships an app that fails only when
  // that module first loads (#52890: koffi's static.js broke dictation).
  const brokenReferences = pathsBeforePrune
    ? prunedRuntimeModuleReferences(nodeModulesDir, pathsBeforePrune, PRUNED_UNUSED_RUNTIME_ENTRIES)
    : []
  if (brokenReferences.length > 0) {
    throw new Error(
      `Pruning packaged node_modules deleted files these imports load:\n${brokenReferences.join('\n')}`
    )
  }
}

/** Returns whether `directory` still has entries; folders left empty are removed. */
function pruneMatchingFiles(directory, shouldPrune) {
  let hasEntries = false
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name)
    const isPruned = entry.isDirectory()
      ? isMsbuildIntermediateDir(directory, entry.name) ||
        !pruneMatchingFiles(entryPath, shouldPrune)
      : entry.isFile() && shouldPrune(entry.name)
    if (isPruned) {
      rmSync(entryPath, { recursive: true, force: true })
    } else {
      hasEntries = true
    }
  }
  return hasEntries
}

// gyp's MSBuild IntDir is <configuration>/obj; linked binaries land in <configuration> itself.
function isMsbuildIntermediateDir(parentDir, name) {
  return name === 'obj' && MSBUILD_CONFIGURATION_DIRS.has(basename(parentDir))
}

module.exports = {
  PACKAGED_RUNTIME_PACKAGE_ROOTS,
  WINDOWS_PACKAGED_RUNTIME_PACKAGE_ROOTS,
  assertPackagedNativeVariantsInstalled,
  assertProcessHostOutputBuilt,
  createPackagedRuntimeNodeModuleResources,
  findAsarEntry,
  isPackagedExternalSpecifier,
  normalizeElectronArchitecture,
  normalizeNodePtyWindowsArch,
  packageNameFromSpecifier,
  prunePackagedNodePty,
  prunePackagedParcelWatcher,
  prunePackagedRuntimeNodeModules,
  prunePackagedRuntimeTypeAndSourceMapArtifacts,
  prunePackagedUnusedSharedFiles,
  prunePackagedZodSources,
  readPackage,
  verifyPackagedMainRuntimeDeps
}
