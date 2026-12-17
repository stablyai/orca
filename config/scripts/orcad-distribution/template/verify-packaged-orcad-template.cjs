const { createHash } = require('node:crypto')
const { existsSync, lstatSync, readFileSync, readdirSync } = require('node:fs')
const { basename, join, relative, sep } = require('node:path')
const {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  compareCodeUnits,
  isSafeOrcadPackagedCommonPath,
  orcadMobileWebAssetFilenames,
  orcadTemplateCommonFilenames,
  orcadTemplatePackagedRipgrep,
  orcadTemplateTargetFilenames
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const {
  ORCAD_WEB_CLIENT_FILES,
  orcadWebClientFilenames
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-web-client-artifacts.ts')
const { verifyNativeBinaryFormat } = require('../../native-build/native-binary-format.mjs')
const {
  COMPAT_SLOT_GLIBC_FLOOR,
  verifyLinuxGlibcFloor
} = require('../../native-build/linux/verify-linux-glibc-floor.cjs')
const {
  isOrcadNativeBinaryArtifact,
  orcadStandaloneTemplateCommonFilenames,
  orcadStandaloneTemplateTargetFilenames
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts')
const {
  COMPAT_SERVER_TARGETS,
  ORCAD_TEMPLATE_TARGETS,
  pinnedNodeRuntimeAsset
} = require('../../../../src/shared/node-runtime/node-runtime-pin.ts')

const SHA256_PATTERN = /^[a-f0-9]{64}$/
const BROWSER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const TEMPLATE_SCHEMA_VERSION = 3

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function readManifest(templateDir) {
  const path = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(
      `[verify-packaged-orcad-template] invalid manifest at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function requireRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`[verify-packaged-orcad-template] ${label} must be an object`)
  }
  return value
}

function requireSha256(value, label) {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`[verify-packaged-orcad-template] ${label} must be a SHA-256 digest`)
  }
  return value
}

function requireRegularFile(path, label) {
  let metadata
  try {
    metadata = lstatSync(path)
  } catch {
    throw new Error(`[verify-packaged-orcad-template] missing ${label} at ${path}`)
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`[verify-packaged-orcad-template] ${label} is not a regular file at ${path}`)
  }
}

function verifyFile(path, expected, label) {
  requireRegularFile(path, label)
  const actual = sha256(path)
  if (actual !== expected) {
    throw new Error(
      `[verify-packaged-orcad-template] ${label} checksum mismatch: expected ${expected}, got ${actual}`
    )
  }
}

function requireExactNames(actual, expected, label) {
  const actualNames = [...actual].sort()
  const expectedNames = [...expected].sort()
  if (
    actualNames.length !== expectedNames.length ||
    actualNames.some((name, index) => name !== expectedNames[index])
  ) {
    throw new Error(
      `[verify-packaged-orcad-template] ${label} mismatch: expected=${expectedNames.join(',')} actual=${actualNames.join(',')}`
    )
  }
}

function listFiles(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
}

function requireContent(path, expected, label) {
  if (readFileSync(path, 'utf8').trim() !== expected) {
    throw new Error(`[verify-packaged-orcad-template] ${label} disagrees`)
  }
}

function readPackagedCommonPaths(manifest) {
  const hasPackagedCommon = Object.hasOwn(manifest, 'packagedCommonPaths')
  if (hasPackagedCommon && manifest.schemaVersion !== 5 && manifest.schemaVersion !== 6) {
    throw new Error(
      '[verify-packaged-orcad-template] packagedCommonPaths requires schemaVersion 5 or 6'
    )
  }
  return hasPackagedCommon ? requireRecord(manifest.packagedCommonPaths, 'packagedCommonPaths') : {}
}

function resolveOrcadTemplateCommonResourcePath(filename, packagedCommonPaths) {
  const sharedRel = Object.hasOwn(packagedCommonPaths, filename)
    ? packagedCommonPaths[filename]
    : undefined
  if (sharedRel !== undefined) {
    if (!isSafeOrcadPackagedCommonPath(sharedRel)) {
      throw new Error(
        `[verify-packaged-orcad-template] invalid packagedCommonPaths target for ${filename}: ${String(sharedRel)}`
      )
    }
    return { resourceRelPath: sharedRel, isShared: true }
  }
  return { resourceRelPath: `orcad-template/${filename}`, isShared: false }
}

function parseOrcadTemplateTargetManifest(target, value, schemaVersion) {
  const targetManifest = requireRecord(value, `${target} manifest`)
  const files = requireRecord(targetManifest.files, `${target} files`)
  const packagedRipgrep = orcadTemplatePackagedRipgrep(
    schemaVersion,
    target,
    targetManifest.packagedRipgrep
  )
  const hasBrowserName = Object.hasOwn(targetManifest, 'browserName')
  const hasBrowserSha256 = Object.hasOwn(targetManifest, 'browserSha256')
  if (hasBrowserName !== hasBrowserSha256) {
    throw new Error(
      `[verify-packaged-orcad-template] ${target} browserName and browserSha256 must both be present`
    )
  }
  const packagedBrowser = Object.hasOwn(targetManifest, 'packagedBrowser')
  if (packagedBrowser && (targetManifest.packagedBrowser !== true || !hasBrowserName)) {
    throw new Error(`[verify-packaged-orcad-template] ${target} packagedBrowser is invalid`)
  }
  let browserName = null
  if (hasBrowserName) {
    browserName = targetManifest.browserName
    if (
      typeof browserName !== 'string' ||
      !BROWSER_NAME_PATTERN.test(browserName) ||
      basename(browserName) !== browserName
    ) {
      throw new Error(`[verify-packaged-orcad-template] ${target} browserName is invalid`)
    }
  }
  const targetPrefix = `orcad-template/${ORCAD_TEMPLATE_TARGETS_DIR}/${target}`
  return {
    targetManifest,
    files,
    packagedRipgrep,
    hasBrowserName,
    browserName,
    packagedBrowser,
    resolveFileResourcePath: (filename) =>
      filename === packagedRipgrep ? filename : `${targetPrefix}/${filename}`,
    browserResourcePath: hasBrowserName
      ? packagedBrowser
        ? browserName
        : `${targetPrefix}/${browserName}`
      : null
  }
}

/** Returns every `resources/`-relative file path referenced by an `orcad-template.json` manifest. */
function listOrcadTemplateResourcePaths(manifest) {
  const record = requireRecord(manifest, 'manifest')
  const packagedCommonPaths = readPackagedCommonPaths(record)
  const commonSha256 = requireRecord(record.commonSha256, 'commonSha256')
  const manifestTargets = requireRecord(record.targets, 'targets')
  const paths = new Set([`orcad-template/${ORCAD_TEMPLATE_MANIFEST_FILENAME}`])
  for (const filename of Object.keys(commonSha256)) {
    paths.add(resolveOrcadTemplateCommonResourcePath(filename, packagedCommonPaths).resourceRelPath)
  }
  for (const [target, value] of Object.entries(manifestTargets)) {
    const parsed = parseOrcadTemplateTargetManifest(target, value, record.schemaVersion)
    for (const filename of Object.keys(parsed.files)) {
      paths.add(parsed.resolveFileResourcePath(filename))
    }
    if (parsed.browserResourcePath) {
      paths.add(parsed.browserResourcePath)
    }
  }
  return [...paths].sort()
}

function verifyTarget(resourcesDir, templateDir, target, value, schemaVersion, standalone) {
  const {
    targetManifest,
    files,
    packagedRipgrep,
    hasBrowserName,
    browserName,
    packagedBrowser,
    resolveFileResourcePath,
    browserResourcePath
  } = parseOrcadTemplateTargetManifest(target, value, schemaVersion)
  const expectedFiles = standalone
    ? orcadStandaloneTemplateTargetFilenames(target)
    : orcadTemplateTargetFilenames(target)
  requireExactNames(Object.keys(files), expectedFiles, `${target} manifest inventory`)
  const targetDir = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target)
  const [targetPlatform, targetArch, targetLibc] = target.split('-')
  const formatOptions =
    targetLibc && targetLibc !== 'glibc217'
      ? { libc: targetLibc }
      : targetLibc === 'glibc217'
        ? { libc: 'glibc' }
        : {}
  for (const filename of expectedFiles) {
    const filePath = join(resourcesDir, ...resolveFileResourcePath(filename).split('/'))
    verifyFile(
      filePath,
      requireSha256(files[filename], `${target} ${filename} checksum`),
      `${target} ${filename}`
    )
    if (isOrcadNativeBinaryArtifact(filename)) {
      verifyNativeBinaryFormat(filePath, targetPlatform, targetArch, formatOptions)
    }
  }
  requireContent(join(targetDir, ORCAD_SERVER_TARGET_FILENAME), target, `${target} server target`)
  if (standalone) {
    const orcadExe = targetPlatform === 'win32' ? 'orcad.exe' : 'orcad'
    requireContent(
      join(targetDir, '.build-hash'),
      requireSha256(files[orcadExe], `${target} ${orcadExe} checksum`).slice(0, 16),
      `${target} .build-hash`
    )
  } else {
    requireContent(
      join(targetDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME),
      pinnedNodeRuntimeAsset(target).executableSha256,
      `${target} runtime reference`
    )
  }

  const inventory = expectedFiles.filter((filename) => filename !== packagedRipgrep)
  if (hasBrowserName) {
    verifyFile(
      join(resourcesDir, ...browserResourcePath.split('/')),
      requireSha256(targetManifest.browserSha256, `${target} browserSha256`),
      `${target} browser`
    )
    if (!packagedBrowser) {
      inventory.push(browserName)
    }
  }
  requireExactNames(listFiles(targetDir), inventory, `${target} file inventory`)
}

/** `targets` narrows the inventory for a CI-only partial template; packaging checks them all. */
function verifyPackagedOrcadTemplate(resourcesDir, targets = ORCAD_TEMPLATE_TARGETS) {
  const templateDir = join(resourcesDir, 'orcad-template')
  const manifest = requireRecord(readManifest(templateDir), 'manifest')
  if (![TEMPLATE_SCHEMA_VERSION, 4, 5, 6].includes(manifest.schemaVersion)) {
    throw new Error(
      `[verify-packaged-orcad-template] manifest schemaVersion must be ${TEMPLATE_SCHEMA_VERSION}, 4, 5, or 6`
    )
  }
  const standalone = manifest.schemaVersion === 6 && manifest.runtime === 'standalone-bun'
  if (manifest.schemaVersion === 6) {
    if (manifest.runtime !== 'standalone-bun') {
      throw new Error(
        '[verify-packaged-orcad-template] schemaVersion 6 requires runtime "standalone-bun"'
      )
    }
  } else if (manifest.runtime !== undefined && manifest.runtime !== 'node') {
    throw new Error(
      `[verify-packaged-orcad-template] schemaVersion ${String(manifest.schemaVersion)} does not support runtime ${String(manifest.runtime)}`
    )
  }
  const packagedCommonPaths = readPackagedCommonPaths(manifest)
  const commonSha256 = requireRecord(manifest.commonSha256, 'commonSha256')
  const resolveCommonPath = (filename) => {
    const { resourceRelPath, isShared } = resolveOrcadTemplateCommonResourcePath(
      filename,
      packagedCommonPaths
    )
    if (isShared && existsSync(join(templateDir, ...filename.split('/')))) {
      throw new Error(
        `[verify-packaged-orcad-template] duplicate common file still on disk: ${filename}`
      )
    }
    return join(resourcesDir, ...resourceRelPath.split('/'))
  }
  const pageManifest = resolveCommonPath(ORCAD_MOBILE_WEB_MANIFEST)
  verifyFile(
    pageManifest,
    requireSha256(commonSha256[ORCAD_MOBILE_WEB_MANIFEST], `${ORCAD_MOBILE_WEB_MANIFEST} checksum`),
    ORCAD_MOBILE_WEB_MANIFEST
  )
  const pageAssets = orcadMobileWebAssetFilenames(readFileSync(pageManifest, 'utf8'))
  // The browser client is optional in a template, but once listed every file it names is required.
  if (Object.hasOwn(commonSha256, ORCAD_WEB_CLIENT_FILES)) {
    const webClientFiles = resolveCommonPath(ORCAD_WEB_CLIENT_FILES)
    verifyFile(
      webClientFiles,
      requireSha256(commonSha256[ORCAD_WEB_CLIENT_FILES], `${ORCAD_WEB_CLIENT_FILES} checksum`),
      ORCAD_WEB_CLIENT_FILES
    )
    pageAssets.push(...orcadWebClientFilenames(readFileSync(webClientFiles, 'utf8')))
    pageAssets.sort(compareCodeUnits)
  }
  const commonFilenames = standalone
    ? orcadStandaloneTemplateCommonFilenames(pageAssets)
    : orcadTemplateCommonFilenames(pageAssets)
  requireExactNames(Object.keys(commonSha256), commonFilenames, 'common manifest inventory')
  const commonSet = new Set(commonFilenames)
  for (const filename of Object.keys(packagedCommonPaths)) {
    if (!commonSet.has(filename)) {
      throw new Error(
        `[verify-packaged-orcad-template] packagedCommonPaths references unknown common file: ${filename}`
      )
    }
  }
  for (const filename of commonFilenames) {
    verifyFile(
      resolveCommonPath(filename),
      requireSha256(commonSha256[filename], `${filename} checksum`),
      filename
    )
  }

  const manifestTargets = requireRecord(manifest.targets, 'targets')
  // Compat targets (design D6 rung B) are optional: a build without the compat slot omits them.
  const compatTargets = COMPAT_SERVER_TARGETS.filter((target) =>
    Object.hasOwn(manifestTargets, target)
  )
  const expectedTargets = [...targets, ...compatTargets]
  requireExactNames(Object.keys(manifestTargets), expectedTargets, 'target manifest inventory')
  requireExactNames(
    readdirSync(join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR)),
    expectedTargets,
    'target directory inventory'
  )
  for (const target of expectedTargets) {
    verifyTarget(
      resourcesDir,
      templateDir,
      target,
      manifestTargets[target],
      manifest.schemaVersion,
      standalone
    )
  }
  if (Object.hasOwn(manifest, 'targetAliases')) {
    if (!standalone) {
      throw new Error(
        '[verify-packaged-orcad-template] targetAliases requires schemaVersion 6 standalone-bun'
      )
    }
    const aliases = requireRecord(manifest.targetAliases, 'targetAliases')
    for (const [alias, canonical] of Object.entries(aliases)) {
      if (
        typeof canonical !== 'string' ||
        Object.hasOwn(manifestTargets, alias) ||
        !Object.hasOwn(manifestTargets, canonical)
      ) {
        throw new Error(
          `[verify-packaged-orcad-template] invalid targetAliases entry ${alias} -> ${String(canonical)}`
        )
      }
      if (alias === 'linux-x64-glibc217') {
        if (canonical !== 'linux-x64-glibc') {
          throw new Error(
            `[verify-packaged-orcad-template] linux-x64-glibc217 must alias linux-x64-glibc, got ${canonical}`
          )
        }
        if (process.platform === 'linux') {
          verifyLinuxGlibcFloor(join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, canonical), {
            targetArch: 'x64',
            glibcFloor: COMPAT_SLOT_GLIBC_FLOOR
          })
        }
      }
    }
  }
  console.log(
    `[verify-packaged-orcad-template] OK — verified ${expectedTargets.length} ${standalone ? 'standalone Bun' : 'Node'} targets`
  )
}

module.exports = {
  TEMPLATE_SCHEMA_VERSION,
  listOrcadTemplateResourcePaths,
  verifyPackagedOrcadTemplate
}
