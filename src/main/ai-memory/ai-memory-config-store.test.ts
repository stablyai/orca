import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getFolderBasename, resolveAutoMatchedProject } from './ai-memory-auto-link'
import { AiMemoryConfigStore } from './ai-memory-config-store'
import {
  DEFAULT_AI_MEMORY_PROVIDER_ID,
  getAiMemoryProvider,
  listAiMemoryProviders,
  registerAiMemoryProvider
} from './ai-memory-provider-registry'
import {
  readAkitaRepoMarker,
  removeAkitaRepoMarker,
  writeAkitaRepoMarker
} from './providers/akita-ai-memory-cli'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const rawTmp = os.tmpdir()
  const baseTmp =
    process.platform === 'win32' && /appdata[\\/]roaming[\\/]orca/i.test(rawTmp)
      ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Temp')
      : rawTmp
  const dir = await mkdtemp(path.join(baseTmp, 'orca-ai-memory-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('AiMemoryConfigStore', () => {
  it('persists provider config and project links across store instances', async () => {
    const dir = await createTempDir()
    const store = new AiMemoryConfigStore(dir)

    await store.updateConfig({
      providerId: DEFAULT_AI_MEMORY_PROVIDER_ID,
      providerConfig: {
        serverUrl: 'http://127.0.0.1:48100',
        authToken: 'secret-token-123',
        defaultWorkspace: 'team-alpha'
      }
    })
    const diskRaw = await readFile(path.join(dir, 'ai-memory-config.json'), 'utf8')
    expect(diskRaw).not.toContain('secret-token-123')
    expect(diskRaw).toContain('sealedAuthToken')
    await store.setProjectLink({
      repoId: 'repo-1',
      repoPath: '/repos/demo',
      repoName: 'demo',
      providerId: DEFAULT_AI_MEMORY_PROVIDER_ID,
      workspace: 'team-alpha',
      project: 'demo-mem',
      linkedAt: '2026-12-05T00:00:00.000Z'
    })

    const reloaded = await new AiMemoryConfigStore(dir).load()
    expect(reloaded.activeProviderId).toBe(DEFAULT_AI_MEMORY_PROVIDER_ID)
    expect(reloaded.providers[DEFAULT_AI_MEMORY_PROVIDER_ID]?.serverUrl).toBe(
      'http://127.0.0.1:48100'
    )
    expect(reloaded.providers[DEFAULT_AI_MEMORY_PROVIDER_ID]?.authToken).toBe('secret-token-123')
    expect(reloaded.providers[DEFAULT_AI_MEMORY_PROVIDER_ID]?.defaultWorkspace).toBe('team-alpha')
    expect(reloaded.projectLinks['repo-1']?.project).toBe('demo-mem')

    await store.removeProjectLink('repo-1')
    const afterUnlink = await new AiMemoryConfigStore(dir).load()
    expect(afterUnlink.projectLinks['repo-1']).toBeUndefined()
    expect(afterUnlink.unlinkedRepoIds).toContain('repo-1')
  })

  it('serializes concurrent link mutations without losing updates and throws on corrupt JSON', async () => {
    const dir = await createTempDir()
    const store = new AiMemoryConfigStore(dir)

    await Promise.all([
      store.setProjectLink({
        repoId: 'repo-a',
        repoPath: '/repos/a',
        repoName: 'a',
        providerId: DEFAULT_AI_MEMORY_PROVIDER_ID,
        workspace: 'default',
        project: 'proj-a',
        linkedAt: '2026-12-06T00:00:00.000Z'
      }),
      store.setProjectLink({
        repoId: 'repo-b',
        repoPath: '/repos/b',
        repoName: 'b',
        providerId: DEFAULT_AI_MEMORY_PROVIDER_ID,
        workspace: 'default',
        project: 'proj-b',
        linkedAt: '2026-12-06T00:00:00.000Z'
      })
    ])

    const reloaded = await new AiMemoryConfigStore(dir).load()
    expect(reloaded.projectLinks['repo-a']?.project).toBe('proj-a')
    expect(reloaded.projectLinks['repo-b']?.project).toBe('proj-b')

    await writeFile(path.join(dir, 'ai-memory-config.json'), '{not-valid-json', 'utf8')
    await expect(new AiMemoryConfigStore(dir).load()).rejects.toThrow()
  })
})

describe('akita repo marker TOML round-trip', () => {
  it('writes, reads, preserves extra TOML sections, and removes .ai-memory.toml', async () => {
    const dir = await createTempDir()
    const markerPath = path.join(dir, '.ai-memory.toml')
    await writeFile(
      markerPath,
      'notes = """\n[not-a-table]\n"""\nproject = "old"\n[recall]\ndefault_global = true\n',
      'utf8'
    )

    await writeAkitaRepoMarker(dir, 'work-1', 'proj-1')
    const detected = await readAkitaRepoMarker(dir)
    expect(detected).toEqual({
      workspace: 'work-1',
      project: 'proj-1',
      markerPath
    })

    const raw = await readFile(markerPath, 'utf8')
    expect(raw).toContain('[recall]')
    expect(raw).toContain('default_global = true')
    expect(raw.match(/^\s*project\s*=/gm)?.length).toBe(1)

    await removeAkitaRepoMarker(dir)
    expect(await readAkitaRepoMarker(dir)).toBeNull()
  })
})

describe('ai-memory-provider-registry', () => {
  it('exposes the default Akita provider and supports registering custom providers dynamically', () => {
    const base = getAiMemoryProvider(DEFAULT_AI_MEMORY_PROVIDER_ID)
    expect(base.descriptor.id).toBe('akita-ai-memory')

    registerAiMemoryProvider({
      ...base,
      descriptor: {
        ...base.descriptor,
        id: 'custom-test-memory',
        name: 'Custom Memory'
      }
    })
    const ids = listAiMemoryProviders().map((item) => item.id)
    expect(ids).toContain('akita-ai-memory')
    expect(ids).toContain('custom-test-memory')
  })
})

describe('ai-memory automatic folder-name linking', () => {
  it('extracts folder basename across Windows and POSIX paths', () => {
    expect(getFolderBasename('I:\\Repos\\bidchex-repos\\bidchex-backend\\')).toBe('bidchex-backend')
    expect(getFolderBasename('/home/dev/repos/ai-memory/')).toBe('ai-memory')
  })

  it('auto-matches by exact folder name and prefers default workspace when no git remote exists', async () => {
    const projects = [
      { workspace: 'other', project: 'my-service', pageCount: 20 },
      { workspace: 'default', project: 'my-service', pageCount: 5 },
      { workspace: 'default', project: 'acme-my-service', pageCount: 50 }
    ]
    const matched = await resolveAutoMatchedProject(
      '/nonexistent/repos/my-service',
      projects,
      'default'
    )
    expect(matched).toEqual({ workspace: 'default', project: 'my-service', pageCount: 5 })
  })

  it('auto-matches <org>-<folder> via .git/config remote or unambiguous suffix', async () => {
    const dir = await createTempDir()
    const repoDir = path.join(dir, 'bidchex-backend')
    await mkdir(path.join(repoDir, '.git'), { recursive: true })
    await writeFile(
      path.join(repoDir, '.git', 'config'),
      '[remote "origin"]\n\turl = git@github.com:bidchex/bidchex-backend.git\n',
      'utf8'
    )

    const projects = [
      { workspace: 'default', project: 'bidchex-backend', pageCount: 2 },
      { workspace: 'default', project: 'other-bidchex-backend', pageCount: 3 },
      { workspace: 'default', project: 'bidchex-bidchex-backend', pageCount: 12 }
    ]
    const matched = await resolveAutoMatchedProject(repoDir, projects, 'default')
    expect(matched?.project).toBe('bidchex-bidchex-backend')
  })

  it('walks up ancestor directories to find .ai-memory.toml like ai-memory natively does', async () => {
    const rootDir = await createTempDir()
    const nestedDir = path.join(rootDir, 'packages', 'api')
    await mkdir(nestedDir, { recursive: true })
    const markerPath = await writeAkitaRepoMarker(rootDir, 'default', 'parent-monorepo')

    const detected = await readAkitaRepoMarker(nestedDir)
    expect(detected).toEqual({
      workspace: 'default',
      project: 'parent-monorepo',
      markerPath
    })
  })

  it('does not guess when multiple ambiguous suffix projects exist without exact match or remote', async () => {
    const projects = [
      { workspace: 'default', project: 'org-a-api', pageCount: 3 },
      { workspace: 'default', project: 'org-b-api', pageCount: 12 }
    ]
    const matched = await resolveAutoMatchedProject('/nonexistent/path/api', projects, 'default')
    expect(matched).toBeNull()
  })
})
