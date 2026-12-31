// Desktop deployment template ships JS/addons for every target, with no Node runtime; SSH/managed deployments materialize its slots.
// Reseal SignPath-modified binaries: node config/scripts/orcad-distribution/template/packaged-orcad-template.cjs --reseal-signed <appDir> <signedListFile>.
const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  writeFileSync
} = require('node:fs')
const { basename, join, relative, resolve, sep } = require('node:path')
const {
  ORCAD_CLI_PACKAGE_FILENAME,
  ORCAD_PROCESS_QUERY_FILENAME,
  ORCAD_PROCESS_QUERY_SHA256_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR
} = require('../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const { verifyPackagedOrcadTemplate } = require('./verify-packaged-orcad-template.cjs')
const {
  compactPackagedOrcadRipgrep,
  resealSignedDarwinPackagedRipgrep,
  resealSignedPackagedRipgrep
} = require('./compact-packaged-orcad-ripgrep.cjs')
const { compactPackagedOrcadTemplate } = require('./compact-packaged-orcad-template.cjs')
const {
  referencePackagedOrcadBrowser,
  resealSignedPackagedBrowser
} = require('./packaged-orcad-browser.cjs')

const ORCAD_TEMPLATE_RESOURCE_DIR = 'orcad-template'
const orcadTemplateExtraResource = { from: 'out/orcad-template', to: ORCAD_TEMPLATE_RESOURCE_DIR }
// Why a second entry: electron-builder's copy filter always drops a source's root node_modules.
const orcadTemplateNodeModulesExtraResource = {
  from: `${orcadTemplateExtraResource.from}/node_modules`,
  to: `${ORCAD_TEMPLATE_RESOURCE_DIR}/node_modules`
}
// Exclude whole tree from automatic codesign (ELF/PE); afterPack signs darwin files and reseals their hashes before app signing.
const orcadTemplateMacSignIgnore = ['/orcad-template/']

/** Only the orcad server binary gets the app entitlements; template helpers sign with defaults. */
function orcadTemplateMacEntitlements(binaryPath, appEntitlementsPath) {
  return basename(binaryPath) === 'orcad' ? appEntitlementsPath : undefined
}

// Mach-O thin (both byte orders, 32/64-bit) and fat headers.
const MACH_O_MAGICS = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'])

/** Release packaging sets it; dev and local builds may ship without the template. */
function isOrcadTemplateRequired(env = process.env) {
  return env.ORCA_REQUIRE_ORCAD_TEMPLATE === '1'
}

// Why: electron-builder only warns on a missing extraResources source.
function assertOrcadTemplateBuilt(
  projectDir = join(__dirname, '../../..', '..'),
  env = process.env
) {
  const manifest = join(
    projectDir,
    orcadTemplateExtraResource.from,
    ORCAD_TEMPLATE_MANIFEST_FILENAME
  )
  if (isOrcadTemplateRequired(env) && !existsSync(manifest)) {
    throw new Error(
      `ORCA_REQUIRE_ORCAD_TEMPLATE=1 but ${manifest} is missing; download the merged template ` +
        'from the release template job, or build it with `pnpm build:orcad-template`.'
    )
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function writeFileAtomic(filePath, content) {
  const tempPath = `${filePath}.${process.pid}.tmp`
  writeFileSync(tempPath, content)
  renameSync(tempPath, filePath)
}

function stampPackagedOrcadTemplateVersion(templateDir, version) {
  if (typeof version !== 'string' || version.length === 0) {
    return
  }
  const packageJsonPath = join(templateDir, ...ORCAD_CLI_PACKAGE_FILENAME.split('/'))
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  if (packageJson.version === version) {
    return
  }
  // Temp-and-rename avoids mutating hard-linked files in out/orcad-template.
  writeFileAtomic(packageJsonPath, `${JSON.stringify({ ...packageJson, version })}\n`)
  resealOrcadTemplateManifest(templateDir, [ORCAD_CLI_PACKAGE_FILENAME])
}

function isMachO(path) {
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(4)
    return readSync(fd, header, 0, 4, 0) === 4 && MACH_O_MAGICS.has(header.toString('hex'))
  } finally {
    closeSync(fd)
  }
}

/** Template-relative paths of the darwin targets' Mach-O files, which macOS signing rewrites. */
function findOrcadTemplateMachOFiles(templateDir) {
  const targetsDir = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR)
  return readdirSync(targetsDir)
    .filter((target) => target.startsWith('darwin-'))
    .flatMap((target) =>
      readdirSync(join(targetsDir, target), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && isMachO(join(entry.parentPath, entry.name)))
        .map((entry) =>
          relative(templateDir, join(entry.parentPath, entry.name)).split(sep).join('/')
        )
    )
    .sort()
}

// Reseal only signer-named files; verify all others against build hashes so resealing cannot launder unrelated changes.
function resealOrcadTemplateManifest(templateDir, signedPaths) {
  const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  for (const path of signedPaths) {
    const segments = path.split('/')
    const target =
      segments[0] === ORCAD_TEMPLATE_TARGETS_DIR ? manifest.targets?.[segments[1]] : undefined
    const filename = segments.slice(2).join('/')
    const digest = () => sha256(join(templateDir, ...segments))
    if (target?.files && Object.hasOwn(target.files, filename)) {
      const newDigest = digest()
      target.files[filename] = newDigest
      // Signing mutates `orcad` / `orcad.exe` bytes, so refresh `.build-hash` to match the signed binary.
      if (
        (filename === 'orcad' || filename === 'orcad.exe') &&
        Object.hasOwn(target.files, '.build-hash')
      ) {
        const buildHashPath = join(
          templateDir,
          ORCAD_TEMPLATE_TARGETS_DIR,
          segments[1],
          '.build-hash'
        )
        writeFileSync(buildHashPath, `${newDigest.slice(0, 16)}\n`)
        target.files['.build-hash'] = sha256(buildHashPath)
      }
      // The server checks the helper against this file, so it must name the signed bytes.
      if (
        filename === ORCAD_PROCESS_QUERY_FILENAME &&
        Object.hasOwn(target.files, ORCAD_PROCESS_QUERY_SHA256_FILENAME)
      ) {
        const checksumPath = join(
          templateDir,
          ORCAD_TEMPLATE_TARGETS_DIR,
          segments[1],
          ...ORCAD_PROCESS_QUERY_SHA256_FILENAME.split('/')
        )
        writeFileAtomic(checksumPath, `${newDigest}\n`)
        target.files[ORCAD_PROCESS_QUERY_SHA256_FILENAME] = sha256(checksumPath)
      }
    } else if (target && target.browserName === filename) {
      target.browserSha256 = digest()
    } else if (!target && Object.hasOwn(manifest.commonSha256 ?? {}, path)) {
      manifest.commonSha256[path] = digest()
    } else {
      throw new Error(`[packaged-orcad-template] ${path} is not a template manifest entry`)
    }
  }
  writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

// Notarization requires Developer ID on nested Mach-O: afterPack signs, reseals and verifies exact shipped bytes.
async function finalizePackagedOrcadTemplate(resourcesDir, options) {
  const { platform, version, env = process.env, signMacBinary } = options
  const templateDir = join(resourcesDir, ORCAD_TEMPLATE_RESOURCE_DIR)
  if (!existsSync(templateDir)) {
    if (isOrcadTemplateRequired(env)) {
      throw new Error(`Packaged app is missing the orcad deployment template: ${templateDir}`)
    }
    console.log('[packaged-orcad-template] skipped: this build ships no orcad template')
    return { signedDarwinRipgrep: false }
  }
  // Deduplicate byte-identical ripgrep (including darwin-*) before macOS signing rewrites Mach-O bytes.
  compactPackagedOrcadRipgrep(resourcesDir)
  stampPackagedOrcadTemplateVersion(templateDir, version)
  let signedDarwinRipgrep = false
  if (platform === 'darwin') {
    for (const rgArch of ['darwin-x64', 'darwin-arm64']) {
      const rgPath = join(resourcesDir, 'ripgrep', rgArch, 'rg')
      if (existsSync(rgPath)) {
        await signMacBinary(rgPath)
        signedDarwinRipgrep = true
      }
    }
    resealSignedDarwinPackagedRipgrep(resourcesDir)
    const machO = findOrcadTemplateMachOFiles(templateDir)
    for (const path of machO) {
      await signMacBinary(join(templateDir, ...path.split('/')))
    }
    resealOrcadTemplateManifest(templateDir, machO)
  }
  referencePackagedOrcadBrowser(resourcesDir)
  compactPackagedOrcadTemplate(resourcesDir)
  return { signedDarwinRipgrep }
}

/** `inner-signing-list.txt` lines are app-relative Windows paths; keep the template's. */
function resealSignedWindowsApp(appDir, signedListFile) {
  const prefix = `resources/${ORCAD_TEMPLATE_RESOURCE_DIR}/`
  const signedAppPaths = readFileSync(signedListFile, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll('\\', '/'))
  const signed = signedAppPaths
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))
  const resourcesDir = join(appDir, 'resources')
  if (!existsSync(join(resourcesDir, ORCAD_TEMPLATE_RESOURCE_DIR))) {
    if (isOrcadTemplateRequired()) {
      throw new Error(`Signed app is missing the orcad deployment template under ${resourcesDir}`)
    }
    console.log('[packaged-orcad-template] skipped reseal: this build ships no orcad template')
    return
  }
  resealOrcadTemplateManifest(join(resourcesDir, ORCAD_TEMPLATE_RESOURCE_DIR), signed)
  const signedResources = signedAppPaths
    .filter((path) => path.startsWith('resources/'))
    .map((path) => path.slice(10))
  resealSignedPackagedRipgrep(resourcesDir, signedResources)
  resealSignedPackagedBrowser(resourcesDir, signedResources)
  verifyPackagedOrcadTemplate(resourcesDir)
  console.log(`[packaged-orcad-template] resealed ${signed.length} signed template file(s)`)
}

module.exports = {
  ORCAD_TEMPLATE_RESOURCE_DIR,
  assertOrcadTemplateBuilt,
  finalizePackagedOrcadTemplate,
  findOrcadTemplateMachOFiles,
  isOrcadTemplateRequired,
  orcadTemplateExtraResource,
  orcadTemplateNodeModulesExtraResource,
  orcadTemplateMacEntitlements,
  orcadTemplateMacSignIgnore,
  resealOrcadTemplateManifest,
  resealSignedWindowsApp,
  stampPackagedOrcadTemplateVersion
}

if (require.main === module) {
  const [flag, appDir, signedListFile] = process.argv.slice(2)
  if (flag !== '--reseal-signed' || !appDir || !signedListFile) {
    console.error('usage: packaged-orcad-template.cjs --reseal-signed <appDir> <signedListFile>')
    process.exit(2)
  }
  resealSignedWindowsApp(resolve(appDir), resolve(signedListFile))
}
