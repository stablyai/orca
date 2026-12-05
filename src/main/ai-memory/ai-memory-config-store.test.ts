import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
        defaultWorkspace: 'team-alpha'
      }
    })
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
    expect(reloaded.providers[DEFAULT_AI_MEMORY_PROVIDER_ID]?.defaultWorkspace).toBe('team-alpha')
    expect(reloaded.projectLinks['repo-1']?.project).toBe('demo-mem')

    await store.removeProjectLink('repo-1')
    const afterUnlink = await new AiMemoryConfigStore(dir).load()
    expect(afterUnlink.projectLinks['repo-1']).toBeUndefined()
  })
})

describe('akita repo marker TOML round-trip', () => {
  it('writes, reads, preserves extra TOML sections, and removes .ai-memory.toml', async () => {
    const dir = await createTempDir()
    const markerPath = path.join(dir, '.ai-memory.toml')
    await writeFile(markerPath, '[recall]\ndefault_global = true\n', 'utf8')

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
