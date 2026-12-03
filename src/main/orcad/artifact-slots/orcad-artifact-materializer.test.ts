import { createHash } from 'node:crypto'
import type * as NodeFs from 'node:fs'
import { readOrcadArtifactIdentity } from './orcad-artifact-identity'
import {
  ORCAD_BROWSER_DRIVER_DIRNAME,
  orcadAgentBrowserTargetName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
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
  orcadRipgrepArtifact,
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
  getOrcadTemplateCandidates,
  materializeOrcadArtifact,
  resetOrcadArtifactMaterializationsForTests
} from './orcad-artifact-materializer'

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
  const browserName = orcadAgentBrowserTargetName(target)
  write(join(targetDir, browserName), 'browser')
  write(
    join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME),
    JSON.stringify({
      schemaVersion: 3,
      commonSha256,
      targets: {
        [target]: {
          files,
          browserName,
          browserSha256: sha256(join(targetDir, browserName))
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
  it.skipIf(process.platform === 'win32')(
    'restores executable modes from a template copied without them',
    async () => {
      const target = 'darwin-arm64' as const
      const fixture = createTemplate(target)
      const executables = [
        orcadRipgrepArtifact(target),
        'node_modules/node-pty/build/Release/spawn-helper'
      ]
      for (const filename of executables) {
        chmodSync(join(fixture.templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target, filename), 0o644)
      }
      const artifactDir = await assembleOrcadArtifact({ ...fixture, target })
      for (const filename of executables) {
        expect(statSync(join(artifactDir, filename)).mode & 0o777).toBe(0o755)
      }
    }
  )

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

  it('rejects a self-consistent target marker for a different native slot', async () => {
    const fixture = createTemplate()
    const targetPath = join(
      fixture.templateDir,
      ORCAD_TEMPLATE_TARGETS_DIR,
      TARGET,
      ORCAD_SERVER_TARGET_FILENAME
    )
    write(targetPath, 'linux-x64-musl\n')
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.targets[TARGET]!.files[ORCAD_SERVER_TARGET_FILENAME] = sha256(targetPath)
    })

    await expect(assembleOrcadArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'target identity does not match'
    )
  })

  it('rejects a self-consistent runtime reference to another Node', async () => {
    const fixture = createTemplate()
    const markerPath = join(
      fixture.templateDir,
      ORCAD_TEMPLATE_TARGETS_DIR,
      TARGET,
      ORCAD_NODE_RUNTIME_MARKER_FILENAME
    )
    write(markerPath, `${'0'.repeat(64)}\n`)
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.targets[TARGET]!.files[ORCAD_NODE_RUNTIME_MARKER_FILENAME] = sha256(markerPath)
    })

    await expect(assembleOrcadArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'does not reference the pinned Node'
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

  // Desktop templates omit drivers; the app's resources copy must still reach the slot (#33846).
  it.each(['root', 'nested'] as const)(
    "verifies the app's driver for a %s runtime",
    async (layout) => {
      const fixture = createTemplate()
      const browserName = 'agent-browser-linux-x64'
      renameSync(
        join(fixture.templateDir, ORCAD_TEMPLATE_TARGETS_DIR, TARGET, browserName),
        join(dirname(fixture.templateDir), browserName)
      )
      rewriteManifest(fixture.templateDir, (manifest) => {
        const entry = manifest.targets[TARGET]!
        entry.packagedBrowser = true
        if (layout === 'nested') {
          entry.browserDriverLayout = 'nested-verified'
        }
      })

      const artifactDir = await assembleOrcadArtifact({ ...fixture, target: TARGET })
      const root = join(artifactDir, browserName)
      const nested = join(artifactDir, ORCAD_BROWSER_DRIVER_DIRNAME, browserName)
      expect(readFileSync(layout === 'nested' ? nested : root, 'utf8')).toBe('browser')
      expect(existsSync(layout === 'nested' ? root : nested)).toBe(false)
      const version = readFileSync(join(artifactDir, '.version'), 'utf8').trim()
      expect(await readOrcadArtifactIdentity(artifactDir)).toBe(version)

      const packagedDriver = join(dirname(fixture.templateDir), browserName)
      write(packagedDriver, 'changed browser bytes')
      await expect(assembleOrcadArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
        'browser checksum mismatch'
      )

      rewriteManifest(fixture.templateDir, (manifest) => {
        delete manifest.targets[TARGET]!.browserName
        delete manifest.targets[TARGET]!.browserSha256
        delete manifest.targets[TARGET]!.packagedBrowser
      })
      const withoutDriver = await assembleOrcadArtifact({ ...fixture, target: TARGET })
      expect(readFileSync(join(withoutDriver, '.version'), 'utf8').trim()).not.toBe(version)
      expect(await readOrcadArtifactIdentity(withoutDriver)).toBe(
        readFileSync(join(withoutDriver, '.version'), 'utf8').trim()
      )
    }
  )
})

describe('assembleOrcadArtifact verification record', () => {
  // Move the clock beyond fixture writes so signatures count as settled.
  const later = (): number => Date.now() + 60_000

  async function assembleUntilSlotRecorded(fixture: {
    templateDir: string
    cacheRoot: string
  }): Promise<string> {
    const first = await assembleOrcadArtifact({
      ...fixture,
      target: TARGET,
      now: later,
      trustVerificationRecord: true
    })
    expect(
      await assembleOrcadArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).toBe(first)
    return first
  }

  it('requalifies a v1 digest even when all of its file signatures still match', async () => {
    const fixture = createTemplate()
    const slot = await assembleUntilSlotRecorded(fixture)
    const record = join(fixture.cacheRoot, TARGET, '.verified-sources.json')
    const legacy = JSON.parse(readFileSync(record, 'utf8'))
    legacy.version = 1
    legacy.contentDigest = 'fa1234567890'
    write(record, JSON.stringify(legacy))

    expect(await assembleUntilSlotRecorded(fixture)).toBe(slot)
    const requalified = JSON.parse(readFileSync(record, 'utf8'))
    expect(requalified.version).toBe(2)
    expect(requalified.contentDigest).toBe(
      readFileSync(join(slot, '.version'), 'utf8').trim().split('+')[1]
    )
  })

  it('hashes again when a template file is rewritten in place at the same size', async () => {
    const fixture = createTemplate()
    await assembleUntilSlotRecorded(fixture)
    const templateEntry = join(fixture.templateDir, 'orcad.js')
    writeFileSync(templateEntry, 'orcad-ENTRY')

    await expect(
      assembleOrcadArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).rejects.toThrow('orcad template orcad.js checksum mismatch')
  })

  it('hashes again when the manifest no longer lists the recorded digest', async () => {
    const fixture = createTemplate()
    await assembleUntilSlotRecorded(fixture)
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.commonSha256['orcad.js'] = 'f'.repeat(64)
    })

    await expect(
      assembleOrcadArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).rejects.toThrow('orcad template orcad.js checksum mismatch')
  })

  it('repairs a recorded slot whose file was rewritten in place at the same size', async () => {
    const fixture = createTemplate()
    const slot = await assembleUntilSlotRecorded(fixture)
    writeFileSync(join(slot, 'orcad.js'), 'orcad-ENTRY')

    const repaired = await assembleOrcadArtifact({
      ...fixture,
      target: TARGET,
      now: later,
      trustVerificationRecord: true
    })
    expect(repaired).toBe(`${slot}.repair-1`)
    expect(readFileSync(join(repaired, 'orcad.js'), 'utf8')).toBe('orcad-entry')
  })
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

  it('materializes from Resources/orcad-template into userData with no explicit paths', async () => {
    const { resourcesDir, userData } = installPackagedApp()

    expect(getOrcadTemplateCandidates()[0]).toBe(join(resourcesDir, 'orcad-template'))
    const artifact = await materializeOrcadArtifact(TARGET)
    expect(dirname(dirname(artifact))).toBe(join(userData, 'orcad-artifacts'))
    expect(readFileSync(join(artifact, 'orcad.js'), 'utf8')).toBe('orcad-entry')
  })

  it('materializes schemaVersion 5 deduplicated common files and darwin ripgrep from Resources/', async () => {
    const darwinTarget: NodeRuntimeTarget = 'darwin-arm64'
    const { resourcesDir } = installPackagedApp(darwinTarget)
    const templateDir = join(resourcesDir, 'orcad-template')
    const manifestPath = join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

    const sharedMobileManifest = join(
      resourcesDir,
      'app.asar.unpacked',
      ...ORCAD_MOBILE_WEB_MANIFEST.split('/')
    )
    mkdirSync(dirname(sharedMobileManifest), { recursive: true })
    renameSync(join(templateDir, ...ORCAD_MOBILE_WEB_MANIFEST.split('/')), sharedMobileManifest)

    const darwinRipgrepRel = 'ripgrep/darwin-arm64/rg'
    const sharedRipgrep = join(resourcesDir, ...darwinRipgrepRel.split('/'))
    mkdirSync(dirname(sharedRipgrep), { recursive: true })
    renameSync(
      join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, darwinTarget, ...darwinRipgrepRel.split('/')),
      sharedRipgrep
    )

    manifest.schemaVersion = 5
    manifest.packagedCommonPaths = {
      [ORCAD_MOBILE_WEB_MANIFEST]: `app.asar.unpacked/${ORCAD_MOBILE_WEB_MANIFEST}`
    }
    manifest.targets[darwinTarget].packagedRipgrep = true
    writeFileSync(manifestPath, JSON.stringify(manifest))

    const artifact = await materializeOrcadArtifact(darwinTarget)
    expect(readFileSync(join(artifact, ...ORCAD_MOBILE_WEB_MANIFEST.split('/')), 'utf8')).toBe(
      readFileSync(sharedMobileManifest, 'utf8')
    )
    expect(readFileSync(join(artifact, ...darwinRipgrepRel.split('/')), 'utf8')).toBe(
      readFileSync(sharedRipgrep, 'utf8')
    )
  })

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
