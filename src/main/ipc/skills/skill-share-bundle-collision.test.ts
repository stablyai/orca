import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import type { SkillSharePreview } from '#shared/skills/sharing/skill-sharing-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { extractSkillBundleArchive } from '../../skills/bundle-archive/skill-bundle-extraction'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerSkillCloudIpcHandlers } from './skill-cloud-ipc-handlers'
import { withSkillIpcRegistrar } from './skill-ipc-main-window'

const BUNDLE_NAME = 'api-guide-and-1-more'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-skill-share-test-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** One package per name; an unpinned link serves its package's last published version. */
function createSharing() {
  type Version = { createdAt: string; manifest: { bundleName: string; skills: { name: string }[] } }
  const packages = new Map<string, Version[]>()
  const linkedPackages: string[] = []
  let uploads = 0
  let discovered: DiscoveredSkill[] = []
  const runtime = {
    findOwnedSkillPackageId: async (name: string) => ({
      status: 'ok',
      value:
        [...packages].find(([, versions]) => versions.at(-1)?.manifest.bundleName === name)?.[0] ??
        null
    }),
    getSkillPackage: vi.fn(async (packageId: string) => ({
      status: 'ok',
      value: { versions: packages.get(packageId) }
    })),
    publishSkillPackageVersion: async (request: { archivePath: string; packageId: string }) => {
      uploads += 1
      const archivePath = join(root, `upload-${uploads}.tar.gz`)
      await copyFile(request.archivePath, archivePath)
      const { manifest } = await extractSkillBundleArchive({
        archivePath,
        destinationDirectory: join(root, `upload-${uploads}`)
      })
      const version = { createdAt: new Date(uploads * 1000).toISOString(), manifest }
      packages.set(request.packageId, [...(packages.get(request.packageId) ?? []), version])
      return { status: 'ok', value: { packageId: request.packageId } }
    },
    createSkillPackageShare: async (packageId: string) => {
      linkedPackages.push(packageId)
      return { status: 'ok', value: { id: `link-${linkedPackages.length}` } }
    }
  }
  const handlers = new Map<string, IpcHandleListener>()
  withSkillIpcRegistrar(
    { handle: (name, callback) => handlers.set(name, callback) },
    () => true,
    () =>
      registerSkillCloudIpcHandlers(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sharing only calls the methods above.
        runtime as unknown as OrcaRuntimeService,
        async () => ({ skills: discovered, sources: [], scannedAt: 0 })
      )
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: suppress progress for a closed sender.
  const event = { sender: { isDestroyed: () => true } } as unknown as IpcMainInvokeEvent

  return {
    runtime,
    share: async (...names: string[]) => {
      discovered = await Promise.all(names.map(createSkill))
      const preview = await handlers.get('skills:prepareShare')!(event, {
        skillIds: names,
        bundleName: BUNDLE_NAME
      })
      await handlers.get('skills:publishShare')!(event, {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prepareShare result.
        preparationId: (preview as SkillSharePreview).preparationId,
        releaseNotes: ''
      })
    },
    linkedSkills: () =>
      linkedPackages.map((packageId) =>
        packages
          .get(packageId)
          ?.at(-1)
          ?.manifest.skills.map((skill) => skill.name)
      ),
    packageCount: () => packages.size
  }
}

async function createSkill(name: string): Promise<DiscoveredSkill> {
  const directoryPath = join(root, 'skills', name)
  await mkdir(directoryPath, { recursive: true })
  await writeFile(join(directoryPath, 'SKILL.md'), `---\nname: ${name}\n---\n\n# ${name}\n`)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sharing reads only these fields.
  return { id: name, name, description: null, directoryPath } as DiscoveredSkill
}

it('keeps each link on its own skills when two selections derive one bundle name', async () => {
  const sharing = createSharing()
  await sharing.share('api-guide', 'testing')
  await sharing.share('api-guide', 'payroll-internal')
  await sharing.share('api-guide', 'payroll-internal')
  await sharing.share('api-guide', 'testing')

  expect(sharing.linkedSkills()).toEqual([
    ['api-guide', 'testing'],
    ['api-guide', 'payroll-internal'],
    ['api-guide', 'payroll-internal'],
    ['api-guide', 'testing']
  ])
  expect(sharing.packageCount()).toBe(2)
})

it('refuses to share when it cannot read what a same-named package holds', async () => {
  const sharing = createSharing()
  await sharing.share('api-guide', 'testing')
  sharing.runtime.getSkillPackage.mockRejectedValueOnce(new Error('offline'))

  await expect(sharing.share('api-guide', 'payroll-internal')).rejects.toThrow('offline')
  expect(sharing.linkedSkills()).toEqual([['api-guide', 'testing']])
})
