import { createHash } from 'node:crypto'
import type * as NodeFs from 'node:fs'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  pinnedNodeRuntimeAsset,
  type NodeRuntimeTarget
} from '../../../shared/node-runtime/node-runtime-pin'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  ORCAD_VERSION_FILENAME,
  orcadTemplateCommonFilenames,
  orcadTemplateTargetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import {
  assembleOrcadArtifact,
  materializeOrcadArtifact,
  resetOrcadArtifactMaterializationsForTests
} from './orcad-artifact-materializer'
import {
  recordedSlotFromSignatures,
  slotMatchesRecord,
  verifyCompleteArtifact
} from './orcad-artifact-source-verification'
import {
  fileSignature,
  ORCAD_ARTIFACT_VERIFICATION_RECORD_FILENAME
} from './orcad-artifact-verification-record'

const TARGET = 'linux-x64-glibc' as const
const PAGE_ASSETS = ['out/mobile-web/index.html']
const fileReads = vi.hoisted(() => ({ count: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      fileReads.count += 1
      return actual.createReadStream(...args)
    }
  }
})
const temporaryDirs: string[] = []

afterEach(() => {
  resetOrcadArtifactMaterializationsForTests()
  vi.clearAllMocks()
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function write(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

const ManifestSchema = z
  .object({
    targets: z.record(
      z.string(),
      z.object({ files: z.record(z.string(), z.string()) }).passthrough()
    ),
    commonSha256: z.record(z.string(), z.string())
  })
  .passthrough()

function targetContents(target: NodeRuntimeTarget, filename: string): string {
  if (filename === ORCAD_SERVER_TARGET_FILENAME) {
    return `${target}\n`
  }
  if (filename === ORCAD_NODE_RUNTIME_MARKER_FILENAME) {
    return `${pinnedNodeRuntimeAsset(target).executableSha256}\n`
  }
  return `${target}:${filename}`
}

function commonContents(filename: string): string {
  if (filename === ORCAD_MOBILE_WEB_MANIFEST) {
    return JSON.stringify({ assets: [{ path: 'index.html' }] })
  }
  return filename === 'orcad.js' ? 'orcad-entry' : filename
}

function createTemplate(target: NodeRuntimeTarget = TARGET): {
  templateDir: string
  cacheRoot: string
} {
  const root = mkdtempSync(join(tmpdir(), 'orcad-artifact-template-'))
  temporaryDirs.push(root)
  const templateDir = join(root, 'template')
  const cacheRoot = join(root, 'cache')
  const commonSha256: Record<string, string> = {}
  for (const filename of orcadTemplateCommonFilenames(PAGE_ASSETS)) {
    write(join(templateDir, filename), commonContents(filename))
    commonSha256[filename] = sha256(join(templateDir, filename))
  }
  const targetDir = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target)
  const files: Record<string, string> = {}
  for (const filename of orcadTemplateTargetFilenames(target)) {
    write(join(targetDir, filename), targetContents(target, filename))
    files[filename] = sha256(join(targetDir, filename))
  }
  write(join(targetDir, 'agent-browser-linux-x64'), 'browser')
  write(
    join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME),
    JSON.stringify({
      schemaVersion: 3,
      commonSha256,
      targets: {
        [target]: {
          files,
          browserName: 'agent-browser-linux-x64',
          browserSha256: sha256(join(targetDir, 'agent-browser-linux-x64'))
        }
      }
    })
  )
  return { templateDir, cacheRoot }
}

function rewriteManifest(
  templateDir: string,
  change: (manifest: z.infer<typeof ManifestSchema>) => void
): void {
  const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
  const manifest = ManifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')))
  change(manifest)
  write(manifestPath, JSON.stringify(manifest))
}

describe('assembleOrcadArtifact', () => {
  it('ships PDF character maps for remote Drive PDF reads', () => {
    expect(orcadTemplateCommonFilenames(PAGE_ASSETS)).toContain('cmaps/Adobe-CNS1-0.bcmap')
  })

  it('rejects a packaged native file that does not match its manifest', async () => {
    const fixture = createTemplate()
    write(
      join(
        fixture.templateDir,
        ORCAD_TEMPLATE_TARGETS_DIR,
        TARGET,
        'node_modules/node-pty/build/Release/pty.node'
      ),
      'corrupted'
    )

    await expect(assembleOrcadArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'node_modules/node-pty/build/Release/pty.node checksum mismatch'
    )
  })

  it('refuses a template page asset name that escapes the slot', async () => {
    const fixture = createTemplate()
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.commonSha256['out/mobile-web/../../escape.js'] = sha256(
        join(fixture.templateDir, 'out/mobile-web/index.html')
      )
    })
    await expect(assembleOrcadArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'unsafe page asset: out/mobile-web/../../escape.js'
    )
  })

  it('repairs corrupt artifacts beside the old entry and reuses the repair', async () => {
    const fixture = createTemplate()
    const first = await assembleOrcadArtifact({ ...fixture, target: TARGET })
    write(join(first, 'orcad.js'), 'corrupted-cache-entry')

    const repaired = await assembleOrcadArtifact({ ...fixture, target: TARGET })
    expect(repaired).not.toBe(first)
    expect(readFileSync(join(repaired, 'orcad.js'))).toEqual(
      readFileSync(join(fixture.templateDir, 'orcad.js'))
    )
    expect(await assembleOrcadArtifact({ ...fixture, target: TARGET })).toBe(repaired)
    expect(readFileSync(join(first, 'orcad.js'), 'utf8')).toBe('corrupted-cache-entry')
  })
})

describe('assembleOrcadArtifact verification record', () => {
  // Move the clock beyond fixture writes so signatures count as settled.
  const later = (): number => Date.now() + 60_000

  it.skipIf(process.platform === 'win32')(
    'returns no fileSignature for a symlink so a symlink swap cannot spoof a cached slot',
    async () => {
      const fixture = createTemplate()
      const regularFile = join(fixture.templateDir, 'orcad.js')
      const linkPath = join(dirname(fixture.templateDir), 'orcad-link.js')
      symlinkSync(regularFile, linkPath)

      expect((await fileSignature(regularFile, later()))?.settled).toBe(true)
      expect(await fileSignature(linkPath, later())).toBeNull()
    }
  )

  it.skipIf(process.platform === 'win32')(
    're-verifies and repairs an in-process cached slot on modification or symlink swap without writing a disk record',
    async () => {
      const fixture = createTemplate()
      const first = await assembleOrcadArtifact({ ...fixture, target: TARGET, now: later })
      expect(await assembleOrcadArtifact({ ...fixture, target: TARGET, now: later })).toBe(first)
      expect(
        existsSync(join(fixture.cacheRoot, TARGET, ORCAD_ARTIFACT_VERIFICATION_RECORD_FILENAME))
      ).toBe(false)

      const decoy = join(dirname(fixture.templateDir), 'decoy.js')
      writeFileSync(decoy, 'orcad-DECOY')
      unlinkSync(join(first, 'orcad.js'))
      symlinkSync(decoy, join(first, 'orcad.js'))

      const repaired = await assembleOrcadArtifact({ ...fixture, target: TARGET, now: later })
      expect(repaired).toBe(`${first}.repair-1`)
      expect(readFileSync(join(repaired, 'orcad.js'), 'utf8')).toBe('orcad-entry')

      // Settle the repaired slot in process memory, then rewrite in place at the same size.
      expect(await assembleOrcadArtifact({ ...fixture, target: TARGET, now: later })).toBe(repaired)
      writeFileSync(join(repaired, 'orcad.js'), 'orcad-ENTRY')

      const repairedAgain = await assembleOrcadArtifact({ ...fixture, target: TARGET, now: later })
      expect(repairedAgain).toBe(`${first}.repair-2`)
      expect(readFileSync(join(repairedAgain, 'orcad.js'), 'utf8')).toBe('orcad-entry')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'binds slot signatures to O_NOFOLLOW hash handles and rejects symlinks or post-hash directory swaps',
    async () => {
      const fixture = createTemplate()
      const slot = await assembleOrcadArtifact({ ...fixture, target: TARGET, now: later })
      const fullVersion = readFileSync(join(slot, ORCAD_VERSION_FILENAME), 'utf8').trim()
      const sources = [{ filename: 'out/mobile-web/index.html', path: '' }]
      const sourceHashes = new Map([
        ['out/mobile-web/index.html', sha256(join(slot, 'out/mobile-web/index.html'))]
      ])

      const signatures = await verifyCompleteArtifact(
        slot,
        fullVersion,
        sources,
        sourceHashes,
        later()
      )
      expect(signatures).not.toBeNull()
      const recorded = recordedSlotFromSignatures(slot, sources, signatures!)
      expect(recorded).not.toBeNull()

      // Replacing the nested directory after hashing must invalidate the hash-bound signature.
      const nestedDir = join(slot, 'out', 'mobile-web')
      const replacementDir = join(slot, 'out', 'mobile-web-replacement')
      write(join(replacementDir, 'index.html'), readFileSync(join(nestedDir, 'index.html'), 'utf8'))
      rmSync(nestedDir, { recursive: true, force: true })
      renameSync(replacementDir, nestedDir)

      expect(await slotMatchesRecord(slot, fullVersion, sources, recorded, later())).toBe(false)

      // A symlink pointing to identical bytes must be rejected by O_NOFOLLOW verification.
      const decoy = join(dirname(fixture.templateDir), 'valid-index.html')
      write(decoy, readFileSync(join(nestedDir, 'index.html'), 'utf8'))
      unlinkSync(join(nestedDir, 'index.html'))
      symlinkSync(decoy, join(nestedDir, 'index.html'))

      expect(
        await verifyCompleteArtifact(slot, fullVersion, sources, sourceHashes, later())
      ).toBeNull()
    }
  )
})

describe('materializeOrcadArtifact cancellation', () => {
  it('detaches a cancelled caller without cancelling the shared cache fill', async () => {
    const fixture = createTemplate()
    const first = new AbortController()
    const one = materializeOrcadArtifact(TARGET, { ...fixture, signal: first.signal })
    const two = materializeOrcadArtifact(TARGET, fixture)
    first.abort(new Error('first cancelled'))
    await expect(one).rejects.toThrow('first cancelled')
    const artifact = await two
    expect(readFileSync(join(artifact, 'orcad.js'), 'utf8')).toBe('orcad-entry')
  })
})

describe('packaged template lookup', () => {
  const originalResourcesPath = process.resourcesPath
  const originalTemplatePath = process.env.ORCA_ORCAD_TEMPLATE_PATH
  let previousEnvironment: AppEnvironment | null = null

  afterEach(() => {
    Object.defineProperty(process, 'resourcesPath', {
      value: originalResourcesPath,
      configurable: true,
      writable: true
    })
    if (originalTemplatePath === undefined) {
      delete process.env.ORCA_ORCAD_TEMPLATE_PATH
    } else {
      process.env.ORCA_ORCAD_TEMPLATE_PATH = originalTemplatePath
    }
    if (previousEnvironment) {
      setAppEnvironment(previousEnvironment)
    }
  })

  function installPackagedApp(target: NodeRuntimeTarget = TARGET): {
    resourcesDir: string
    userData: string
  } {
    const fixture = createTemplate(target)
    const root = dirname(fixture.templateDir)
    const resourcesDir = join(root, 'Resources')
    mkdirSync(resourcesDir)
    renameSync(fixture.templateDir, join(resourcesDir, 'orcad-template'))
    const userData = join(root, 'userData')
    delete process.env.ORCA_ORCAD_TEMPLATE_PATH
    Object.defineProperty(process, 'resourcesPath', {
      value: resourcesDir,
      configurable: true,
      writable: true
    })
    previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => join(resourcesDir, 'app.asar'),
      getVersion: () => '0.0.0-test',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    return { resourcesDir, userData }
  }

  it('rejects packagedCommonPaths entries outside allowed Resources/ prefixes', async () => {
    const { resourcesDir } = installPackagedApp()
    const manifestPath = join(resourcesDir, 'orcad-template', ORCAD_TEMPLATE_MANIFEST_FILENAME)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.schemaVersion = 5
    manifest.packagedCommonPaths = {
      [ORCAD_MOBILE_WEB_MANIFEST]: 'app.asar.unpacked/out/mobile-web/../../secret'
    }
    writeFileSync(manifestPath, JSON.stringify(manifest))

    await expect(materializeOrcadArtifact(TARGET)).rejects.toThrow(
      /invalid packagedCommonPaths entry/
    )
  })
})
