import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { PROTOCOL_VERSION } from '../../../../src/main/daemon/protocol/daemon-protocol-version.ts'
import { readManifestDaemonProtocolVersion } from '../../../../src/shared/updater/daemon-protocol-downgrade.ts'

const require = createRequire(import.meta.url)
const builderConfig = require('../../../electron-builder.config.cjs')
// app-builder-lib is electron-builder's own manifest writer; resolve it through electron-builder.
const requireFromBuilder = createRequire(require.resolve('electron-builder/package.json'))
const requireFromLib = createRequire(requireFromBuilder.resolve('app-builder-lib/package.json'))
const { Platform } = requireFromLib('./out/core')
const { Arch } = requireFromLib('builder-util')
const { createUpdateInfoTasks, writeUpdateInfoFiles } = requireFromLib(
  './out/publish/updateInfoBuilder'
)

const workDir = mkdtempSync(join(tmpdir(), 'orca-update-manifest-'))
afterAll(() => rmSync(workDir, { recursive: true, force: true }))

const LEGS = [
  {
    platform: Platform.MAC,
    arch: Arch.arm64,
    file: 'Orca-1.0.0-arm64-mac.zip',
    yml: 'latest-mac.yml'
  },
  { platform: Platform.WINDOWS, arch: Arch.x64, file: 'orca-windows-setup.exe', yml: 'latest.yml' },
  {
    platform: Platform.WINDOWS,
    arch: Arch.arm64,
    file: 'orca-windows-setup-arm64.exe',
    yml: 'latest-arm64.yml',
    channel: 'latest-arm64'
  },
  {
    platform: Platform.LINUX,
    arch: Arch.x64,
    file: 'orca-linux.AppImage',
    yml: 'latest-linux.yml'
  },
  {
    platform: Platform.LINUX,
    arch: Arch.arm64,
    file: 'orca-linux-arm64.AppImage',
    yml: 'latest-linux-arm64.yml'
  }
]

// The updater refuses older-protocol releases only if every built manifest says which protocol it ships.
describe('built update manifests', () => {
  it.each(LEGS)(
    '$yml carries the daemon protocol',
    async ({ platform, arch, file, yml, channel }) => {
      const outDir = mkdtempSync(join(workDir, 'leg-'))
      const artifact = join(outDir, file)
      writeFileSync(artifact, 'installer')
      const packager = {
        platform,
        appInfo: { version: '1.0.0' },
        platformSpecificBuildOptions: {},
        config: builderConfig,
        info: { metadata: {} },
        getResource: async () => null,
        emitArtifactCreated: async () => {}
      }
      const publish = { ...builderConfig.publish, ...(channel ? { channel } : {}) }
      const tasks = await createUpdateInfoTasks(
        { packager, file: artifact, arch, target: { outDir } },
        [publish]
      )
      await writeUpdateInfoFiles(tasks, packager)

      expect(readdirSync(outDir).filter((name) => name.endsWith('.yml'))).toEqual([yml])
      const manifest = parse(readFileSync(join(outDir, yml), 'utf8'))
      expect(readManifestDaemonProtocolVersion(manifest)).toBe(PROTOCOL_VERSION)
    }
  )
})
