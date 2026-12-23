import { createHash } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ORCAD_TEMPLATE_TARGETS,
  pinnedNodeRuntimeAsset
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  ORCAD_CLI_PACKAGE_FILENAME,
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  orcadTemplateCommonFilenames,
  orcadTemplateTargetFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import {
  isOrcadNativeBinaryArtifact,
  orcadStandaloneTemplateCommonFilenames,
  orcadStandaloneTemplateTargetFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'

const require = createRequire(import.meta.url)
const {
  finalizePackagedOrcadTemplate,
  orcadTemplateMacEntitlements
} = require('./packaged-orcad-template.cjs')
const { verifyPackagedOrcadTemplate } = require('./verify-packaged-orcad-template.cjs')

const ENTITLEMENTS = '/repo/resources/build/entitlements.mac.plist'
const TEMPLATE_DIR = join('/app/Contents/Resources', 'orcad-template')
const PAGE_ASSETS = ['out/mobile-web/index.html']
const BASE_PACKAGE = {
  type: 'commonjs',
  private: true,
  version: '1.4.214',
  commit: 'abcdef123456'
}
const tempDirs = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function minimalNativeBinary(target) {
  const [platform, arch] = target.split('-')
  if (platform === 'darwin') {
    const buf = Buffer.alloc(32)
    buf.writeUInt32LE(0xfeedfacf, 0)
    buf.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4)
    buf.writeUInt32LE(2, 12)
    return buf
  }
  if (platform === 'linux') {
    const buf = Buffer.alloc(64)
    buf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0)
    buf.writeUInt16LE(2, 16)
    buf.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
    buf.writeBigUInt64LE(1n, 24)
    return buf
  }
  const buf = Buffer.alloc(0x80)
  buf[0] = 0x4d
  buf[1] = 0x5a
  buf.writeUInt32LE(0x40, 0x3c)
  buf.write('PE\0\0', 0x40, 'latin1')
  buf.writeUInt16LE(arch === 'arm64' ? 0xaa64 : 0x8664, 0x44)
  buf.writeUInt16LE(0x0002, 0x56)
  return buf
}

function writeAndHardLink(sourceRoot, packagedRoot, relPath, content) {
  const segments = relPath.split('/')
  const sourcePath = join(sourceRoot, ...segments)
  const packagedPath = join(packagedRoot, ...segments)
  mkdirSync(dirname(sourcePath), { recursive: true })
  mkdirSync(dirname(packagedPath), { recursive: true })
  writeFileSync(sourcePath, content)
  linkSync(sourcePath, packagedPath)
  return sha256(content)
}

function createHardLinkedTemplateFixture({ standalone = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'orca-packaged-template-'))
  tempDirs.push(root)
  const sourceTemplateDir = join(root, 'out', 'orcad-template')
  const resourcesDir = join(root, 'resources')
  const packagedTemplateDir = join(resourcesDir, 'orcad-template')

  const commonFiles = standalone
    ? orcadStandaloneTemplateCommonFilenames(PAGE_ASSETS)
    : orcadTemplateCommonFilenames(PAGE_ASSETS)
  const commonSha256 = {}
  for (const filename of commonFiles) {
    let content = Buffer.from(`common:${filename}`)
    if (filename === ORCAD_CLI_PACKAGE_FILENAME) {
      content = Buffer.from(`${JSON.stringify(BASE_PACKAGE)}\n`)
    } else if (filename === ORCAD_MOBILE_WEB_MANIFEST) {
      content = Buffer.from(JSON.stringify({ assets: [{ path: 'index.html' }] }))
    }
    commonSha256[filename] = writeAndHardLink(
      sourceTemplateDir,
      packagedTemplateDir,
      filename,
      content
    )
  }

  const targets = {}
  for (const target of ORCAD_TEMPLATE_TARGETS) {
    const targetFiles = standalone
      ? orcadStandaloneTemplateTargetFilenames(target)
      : orcadTemplateTargetFilenames(target)
    const files = {}
    const orcadExe = target.startsWith('win32-') ? 'orcad.exe' : 'orcad'
    let orcadHash = ''
    for (const filename of targetFiles) {
      if (standalone && filename === '.build-hash') {
        continue
      }
      let content
      if (filename === ORCAD_SERVER_TARGET_FILENAME) {
        content = Buffer.from(`${target}\n`)
      } else if (filename === ORCAD_NODE_RUNTIME_MARKER_FILENAME) {
        content = Buffer.from(`${pinnedNodeRuntimeAsset(target).executableSha256}\n`)
      } else if (isOrcadNativeBinaryArtifact(filename)) {
        content = minimalNativeBinary(target)
      } else {
        content = Buffer.from(`${target}:${filename}`)
      }
      const digest = writeAndHardLink(
        sourceTemplateDir,
        packagedTemplateDir,
        `${ORCAD_TEMPLATE_TARGETS_DIR}/${target}/${filename}`,
        content
      )
      files[filename] = digest
      if (standalone && filename === orcadExe) {
        orcadHash = digest
      }
    }
    if (standalone) {
      files['.build-hash'] = writeAndHardLink(
        sourceTemplateDir,
        packagedTemplateDir,
        `${ORCAD_TEMPLATE_TARGETS_DIR}/${target}/.build-hash`,
        Buffer.from(`${orcadHash.slice(0, 16)}\n`)
      )
    }
    targets[target] = { files }
  }

  const manifest = standalone
    ? { schemaVersion: 6, runtime: 'standalone-bun', commonSha256, targets }
    : { schemaVersion: 3, commonSha256, targets }
  writeAndHardLink(
    sourceTemplateDir,
    packagedTemplateDir,
    ORCAD_TEMPLATE_MANIFEST_FILENAME,
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)
  )

  return { sourceTemplateDir, resourcesDir, packagedTemplateDir }
}

describe('orcadTemplateMacEntitlements', () => {
  it('gives the orcad server binary the app entitlements', () => {
    const orcad = join(TEMPLATE_DIR, 'targets', 'darwin-arm64', 'orcad')
    expect(orcadTemplateMacEntitlements(orcad, ENTITLEMENTS)).toBe(ENTITLEMENTS)
  })

  it('signs other template binaries with default entitlements', () => {
    for (const path of [
      join('/app/Contents/Resources', 'ripgrep', 'darwin-arm64', 'rg'),
      join(TEMPLATE_DIR, 'targets', 'darwin-x64', 'orcad-browser'),
      join(TEMPLATE_DIR, 'targets', 'darwin-x64', 'orcad.node'),
      join(TEMPLATE_DIR, 'orcad', 'addon.node')
    ]) {
      expect(orcadTemplateMacEntitlements(path, ENTITLEMENTS)).toBeUndefined()
    }
  })
})

describe('finalizePackagedOrcadTemplate version stamping', () => {
  const hourlyVersion = '1.4.312-hourly.202612151802'

  it.each([
    { label: 'Node (schemaVersion 3)', standalone: false },
    { label: 'standalone Bun (schemaVersion 6)', standalone: true }
  ])(
    'stamps dev-channel version, reseals manifest, and leaves hard-linked source untouched for $label',
    async ({ standalone }) => {
      const { sourceTemplateDir, resourcesDir, packagedTemplateDir } =
        createHardLinkedTemplateFixture({ standalone })
      const sourcePkgPath = join(sourceTemplateDir, ...ORCAD_CLI_PACKAGE_FILENAME.split('/'))
      const sourceManifestPath = join(sourceTemplateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
      const packagedPkgPath = join(packagedTemplateDir, ...ORCAD_CLI_PACKAGE_FILENAME.split('/'))
      const packagedManifestPath = join(packagedTemplateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
      const originalSourcePkgBytes = readFileSync(sourcePkgPath)
      const originalSourceManifestBytes = readFileSync(sourceManifestPath)

      await finalizePackagedOrcadTemplate(resourcesDir, {
        platform: 'linux',
        version: hourlyVersion
      })

      expect(JSON.parse(readFileSync(packagedPkgPath, 'utf8'))).toEqual({
        type: 'commonjs',
        private: true,
        version: hourlyVersion,
        commit: 'abcdef123456'
      })
      const manifest = JSON.parse(readFileSync(packagedManifestPath, 'utf8'))
      expect(manifest.commonSha256[ORCAD_CLI_PACKAGE_FILENAME]).toBe(
        sha256(readFileSync(packagedPkgPath))
      )
      expect(() => verifyPackagedOrcadTemplate(resourcesDir)).not.toThrow()
      expect(readFileSync(sourcePkgPath)).toEqual(originalSourcePkgBytes)
      expect(readFileSync(sourceManifestPath)).toEqual(originalSourceManifestBytes)
    }
  )

  it('is a byte-for-byte no-op (inode and bytes unchanged) when version already matches', async () => {
    const { resourcesDir, packagedTemplateDir } = createHardLinkedTemplateFixture()
    const packagedPkgPath = join(packagedTemplateDir, ...ORCAD_CLI_PACKAGE_FILENAME.split('/'))
    const packagedManifestPath = join(packagedTemplateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
    const beforePkgBytes = readFileSync(packagedPkgPath)
    const beforeManifestBytes = readFileSync(packagedManifestPath)
    const beforePkgIno = statSync(packagedPkgPath).ino
    const beforeManifestIno = statSync(packagedManifestPath).ino

    await finalizePackagedOrcadTemplate(resourcesDir, {
      platform: 'linux',
      version: BASE_PACKAGE.version
    })

    expect(readFileSync(packagedPkgPath)).toEqual(beforePkgBytes)
    expect(readFileSync(packagedManifestPath)).toEqual(beforeManifestBytes)
    expect(statSync(packagedPkgPath).ino).toBe(beforePkgIno)
    expect(statSync(packagedManifestPath).ino).toBe(beforeManifestIno)
    expect(() => verifyPackagedOrcadTemplate(resourcesDir)).not.toThrow()
  })
})
