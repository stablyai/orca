import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkillDeleteRequest } from '../../../shared/skills/deletion/skill-delete-contract'
import { deleteSkills, previewSkillDeletion } from './skill-deletion'

import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import {
  readSkillInstallReceipt,
  writeSkillInstallReceipt
} from '../transaction-state/skill-install-provenance'
import { skillDeleteJournalPath, writeSkillDeleteJournal } from './skill-delete-recovery'

const roots: string[] = []

beforeEach(() => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  vi.restoreAllMocks()
})

async function fixture(): Promise<{
  home: string
  stateDirectory: string
  canonicalDirectory: string
  file: string
}> {
  const home = await mkdtemp(join(tmpdir(), 'orca-skill-delete-service-'))
  roots.push(home)
  const canonicalDirectory = join(home, '.agents', 'skills', 'demo')
  await mkdir(canonicalDirectory, { recursive: true })
  const file = join(canonicalDirectory, 'SKILL.md')
  await writeFile(file, '---\nname: demo\ndescription: Demo\n---\n\n# Demo\n')
  return { home, stateDirectory: join(home, 'state'), canonicalDirectory, file }
}

async function request(file: string): Promise<SkillDeleteRequest> {
  return {
    operationId: 'op',
    skills: [
      {
        id: 'skill-id',
        directoryPath: join(file, '..'),
        skillFilePath: file,
        name: 'demo',
        updatedAt: (await stat(file)).mtimeMs
      }
    ]
  }
}

function run(
  home: string,
  stateDirectory: string,
  deleteRequest: SkillDeleteRequest,
  filesystem: SkillInstallFilesystem = nativeSkillInstallFilesystem
) {
  return deleteSkills({
    request: deleteRequest,
    target: { kind: 'native-host', cwd: undefined },
    repos: [],
    filesystem,
    stateDirectory,
    homeDir: home,
    lockTimeoutMs: 50
  })
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await lstat(path).catch(() => null))
}

describe('deleteSkills', () => {
  it('removes the canonical skill and its directory alias', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    const directoryAlias = join(home, '.claude', 'skills', 'demo')
    await mkdir(join(home, '.claude', 'skills'), { recursive: true })
    // Product aliases are junctions on Windows (skill-native-alias.ts); POSIX ignores the type.
    await symlink(canonicalDirectory, directoryAlias, 'junction')

    const result = await run(home, stateDirectory, await request(file))
    expect(result.skills[0].status).toBe('deleted')
    expect(await exists(canonicalDirectory)).toBe(false)
    expect(await exists(directoryAlias)).toBe(false)
    expect(await readdir(join(home, '.agents', 'skills'))).toEqual([])
    expect(await exists(skillDeleteJournalPath(stateDirectory, canonicalDirectory))).toBe(false)
  })

  it('finishes a delete journal startup kept before reusing its slot', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    const skillsRoot = join(home, '.agents', 'skills')
    const keptStaging = join(skillsRoot, '.demo.orca-skill-delete-kept')
    await mkdir(keptStaging)
    await writeSkillDeleteJournal(stateDirectory, {
      schemaVersion: 1,
      operation: 'delete',
      phase: 'staged',
      canonicalPath: canonicalDirectory,
      wslDistro: null,
      allowedRoots: [skillsRoot],
      movedCount: 1,
      moves: [{ sourcePath: canonicalDirectory, stagedPath: keptStaging, kind: 'canonical' }]
    })

    const result = await run(home, stateDirectory, await request(file))
    expect(result.skills[0].status).toBe('deleted')
    expect(await readdir(skillsRoot)).toEqual([])
  })

  it('sets an unparsable kept delete journal aside instead of failing every delete', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    const journalPath = skillDeleteJournalPath(stateDirectory, canonicalDirectory)
    await mkdir(join(journalPath, '..'), { recursive: true })
    await writeFile(journalPath, '{"schemaVersion":')

    const result = await run(home, stateDirectory, await request(file))
    expect(result.skills[0].status).toBe('deleted')
    expect(await exists(canonicalDirectory)).toBe(false)
  })

  it("keeps another spelling's valid kept journal in the same slot and fails the delete", async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    const skillsRoot = join(home, '.agents', 'skills')
    const otherSpelling = join(skillsRoot, 'Demo')
    const otherStaging = join(skillsRoot, '.Demo.orca-skill-delete-kept')
    await mkdir(otherStaging)
    const journalPath = skillDeleteJournalPath(stateDirectory, canonicalDirectory)
    await mkdir(join(journalPath, '..'), { recursive: true })
    // Windows keys the slot by the lowercased path, so `Demo`'s journal sits in `demo`'s slot.
    await writeFile(
      journalPath,
      JSON.stringify({
        schemaVersion: 1,
        operation: 'delete',
        phase: 'staged',
        canonicalPath: otherSpelling,
        wslDistro: null,
        allowedRoots: [skillsRoot],
        movedCount: 1,
        moves: [{ sourcePath: otherSpelling, stagedPath: otherStaging, kind: 'canonical' }]
      })
    )

    const result = await run(home, stateDirectory, await request(file))
    expect(result.skills[0].status).toBe('failed')
    expect(await exists(journalPath)).toBe(true)
    expect(await exists(otherStaging)).toBe(true)
  })

  // POSIX file modes; Windows has no chmod-denied read, and root reads past them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'never sets aside a kept journal it could not read',
    async () => {
      const { home, stateDirectory, canonicalDirectory, file } = await fixture()
      const journalPath = skillDeleteJournalPath(stateDirectory, canonicalDirectory)
      await mkdir(join(journalPath, '..'), { recursive: true })
      await writeFile(journalPath, '{}')
      await chmod(journalPath, 0o000)

      const result = await run(home, stateDirectory, await request(file))
      await chmod(journalPath, 0o600)
      expect(result.skills[0].status).toBe('failed')
      expect(await readdir(join(journalPath, '..'))).toEqual([basename(journalPath)])
    }
  )

  // File links need the Windows symlink privilege, which stock hosts lack.
  it.skipIf(process.platform === 'win32')(
    'removes a file alias inside another agent folder',
    async () => {
      const { home, stateDirectory, file } = await fixture()
      const fileAliasDirectory = join(home, '.codex', 'skills', 'demo')
      const fileAlias = join(fileAliasDirectory, 'SKILL.md')
      const notes = join(fileAliasDirectory, 'notes.md')
      await mkdir(fileAliasDirectory, { recursive: true })
      await symlink(file, fileAlias)
      await writeFile(notes, 'kept')

      const result = await run(home, stateDirectory, await request(file))
      expect(result.skills[0].status).toBe('deleted')
      expect(await exists(fileAlias)).toBe(false)
      expect(await readFile(notes, 'utf8')).toBe('kept')
    }
  )

  it('names every skill a pack folder takes along and leaves no link dangling', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    const skillsRoot = join(home, '.claude', 'skills')
    const pack = join(skillsRoot, 'pack')
    const packFile = join(pack, 'SKILL.md')
    const reviewFile = join(pack, 'review', 'SKILL.md')
    const layOut = async (): Promise<void> => {
      await mkdir(join(pack, 'review'), { recursive: true })
      await writeFile(packFile, '---\nname: pack\ndescription: Pack\n---\n')
      await writeFile(reviewFile, '---\nname: review\ndescription: Review\n---\n')
      await symlink(join(pack, 'review'), join(skillsRoot, 'review'), 'junction')
      await symlink(canonicalDirectory, join(pack, 'demo'), 'junction')
    }
    const preview = (deleteRequest: SkillDeleteRequest) =>
      previewSkillDeletion({
        request: deleteRequest,
        target: { kind: 'native-host', cwd: undefined },
        repos: [],
        filesystem: nativeSkillInstallFilesystem,
        stateDirectory,
        homeDir: home
      })

    await layOut()
    const packOnly = await request(packFile)
    expect(
      (await preview(packOnly)).skills.map((skill) => skill.placements.map(({ path }) => path))
    ).toEqual([[pack], [join(skillsRoot, 'review'), join(pack, 'review')]])
    const stuckPack: SkillInstallFilesystem = {
      ...nativeSkillInstallFilesystem,
      rename: async (source, target) => {
        if (source === pack) {
          throw new Error('EBUSY')
        }
        return nativeSkillInstallFilesystem.rename(source, target)
      }
    }
    const stuck = await run(home, stateDirectory, packOnly, stuckPack)
    expect(stuck.skills.map((skill) => skill.status)).toEqual(['failed', 'failed'])
    expect((await readdir(skillsRoot)).toSorted()).toEqual(['pack', 'review'])
    const removed = await run(home, stateDirectory, packOnly)
    expect(removed.skills.map((skill) => skill.status)).toEqual(['deleted', 'deleted'])
    expect(await readdir(skillsRoot)).toEqual([])
    expect(await exists(file)).toBe(true)

    await layOut()
    const all = await Promise.all([packFile, reviewFile, file].map(request))
    const result = await run(home, stateDirectory, {
      operationId: 'op',
      skills: all.map(({ skills }, index) => ({ ...skills[0], id: `skill-${index}` }))
    })
    expect(result.skills.map((skill) => skill.status)).toEqual(['deleted', 'deleted', 'deleted'])
    expect(await readdir(skillsRoot)).toEqual([])
    expect(await exists(canonicalDirectory)).toBe(false)
  })

  it('restores every staged placement when a later rename fails', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    const aliasDirectory = join(home, '.claude', 'skills', 'demo')
    await mkdir(join(home, '.claude', 'skills'), { recursive: true })
    await symlink(canonicalDirectory, aliasDirectory, 'junction')

    let renames = 0
    const filesystem: SkillInstallFilesystem = {
      ...nativeSkillInstallFilesystem,
      rename: async (source, target) => {
        renames += 1
        if (renames === 2) {
          throw new Error('EBUSY')
        }
        return nativeSkillInstallFilesystem.rename(source, target)
      }
    }

    const result = await run(home, stateDirectory, await request(file), filesystem)
    expect(result.skills[0].status).toBe('failed')
    expect(await exists(canonicalDirectory)).toBe(true)
    expect(await exists(aliasDirectory)).toBe(true)
  })

  it('reports partial with the staged paths when the rollback itself fails', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    await mkdir(join(home, '.claude', 'skills'), { recursive: true })
    await symlink(canonicalDirectory, join(home, '.claude', 'skills', 'demo'), 'junction')

    let renames = 0
    const filesystem: SkillInstallFilesystem = {
      ...nativeSkillInstallFilesystem,
      rename: async (source, target) => {
        renames += 1
        if (renames === 1) {
          return nativeSkillInstallFilesystem.rename(source, target)
        }
        throw new Error('EACCES')
      }
    }

    const result = await run(home, stateDirectory, await request(file), filesystem)
    // Partial means neither restored nor removed; failed would falsely imply no change.
    expect(result.skills[0].status).toBe('partial')
    expect(result.skills[0].stagedPaths?.length).toBe(1)
  })

  it('reports partial rather than deleted when a staged removal fails', async () => {
    const { home, stateDirectory, file } = await fixture()
    const filesystem: SkillInstallFilesystem = {
      ...nativeSkillInstallFilesystem,
      remove: async () => {
        throw new Error('EACCES')
      }
    }
    const result = await run(home, stateDirectory, await request(file), filesystem)
    expect(result.skills[0].status).toBe('partial')
    expect(result.skills[0].stagedPaths?.length).toBe(1)
  })

  it('deletes the install receipt so no phantom managed install survives', async () => {
    const { home, stateDirectory, canonicalDirectory, file } = await fixture()
    await writeSkillInstallReceipt(stateDirectory, {
      schemaVersion: 1,
      packageId: 'package_1',
      versionId: 'version_1',
      packageDigest: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      scope: 'global',
      destinationIdentity: 'identity',
      canonicalPath: canonicalDirectory,
      placements: [],
      installedAt: new Date(0).toISOString(),
      hostIdentity: 'host'
    })
    await run(home, stateDirectory, await request(file))
    expect(await readSkillInstallReceipt(stateDirectory, canonicalDirectory)).toBeNull()
  })

  it('removes a link to outside content and leaves the content itself intact', async () => {
    const { home, stateDirectory } = await fixture()
    const managedElsewhere = join(home, '.local', 'share', 'devex', 'skills', 'linked')
    await mkdir(managedElsewhere, { recursive: true })
    await writeFile(
      join(managedElsewhere, 'SKILL.md'),
      '---\nname: linked\ndescription: Linked\n---\n'
    )
    const link = join(home, '.claude', 'skills', 'linked')
    await mkdir(join(home, '.claude', 'skills'), { recursive: true })
    await symlink(managedElsewhere, link, 'junction')

    const result = await run(home, stateDirectory, await request(join(link, 'SKILL.md')))
    expect(result.skills[0].status).toBe('deleted')
    expect(await exists(link)).toBe(false)
    expect(await exists(join(managedElsewhere, 'SKILL.md'))).toBe(true)
  })

  it('blocks a home alias of a user-scoped Claude plugin skill without a workspace', async () => {
    const { home, stateDirectory } = await fixture()
    const installPath = join(home, '.claude', 'plugins', 'cache', 'pstack', '1.0.0')
    const pluginSkill = join(installPath, 'skills', 'poteto')
    await mkdir(pluginSkill, { recursive: true })
    await writeFile(join(pluginSkill, 'SKILL.md'), '---\nname: poteto\ndescription: P\n---\n')
    await writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'pstack@market': true } })
    )
    await writeFile(
      join(home, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'pstack@market': [{ scope: 'user', installPath }] } })
    )
    const link = join(home, '.claude', 'skills', 'poteto')
    await mkdir(join(home, '.claude', 'skills'), { recursive: true })
    await symlink(pluginSkill, link, 'junction')

    const result = await run(home, stateDirectory, await request(join(link, 'SKILL.md')))
    expect(result.skills[0]).toMatchObject({ status: 'skipped', blocked: 'plugin' })
    expect(await exists(link)).toBe(true)
  })

  it('skips a blocked skill without touching disk', async () => {
    const { home, stateDirectory, file } = await fixture()
    const deleteRequest = await request(file)
    const result = await run(home, stateDirectory, {
      ...deleteRequest,
      skills: [{ ...deleteRequest.skills[0], updatedAt: 1 }]
    })
    expect(result.skills[0]).toMatchObject({ status: 'skipped', blocked: 'stale' })
    expect(await exists(file)).toBe(true)
  })
})
