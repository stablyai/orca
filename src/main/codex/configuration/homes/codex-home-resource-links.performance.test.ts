// Perf contract (#71058): syncSystemCodexResourcesIntoManagedHome runs on every launch and
// read-only app-server prepare. The same-folder guard must resolve the source and managed homes
// once per sync (2 realpath calls), not repeat 2 calls per resource entry.
import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CODEX_BUNDLED_MARKETPLACES_ENTRY,
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return { ...original, realpath: vi.fn(original.realpath) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fsPromises>()
  return { ...original, realpath: vi.fn(original.realpath) }
})

function clearRealpathCounts(): void {
  vi.mocked(fsPromises.realpath).mockClear()
  vi.mocked(fs.realpath).mockClear()
}

function totalRealpathCalls(): number {
  return vi.mocked(fsPromises.realpath).mock.calls.length + vi.mocked(fs.realpath).mock.calls.length
}

const roots: string[] = []

function makeRoot(): string {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'orca-codex-resource-perf-')))
  roots.push(root)
  return root
}

function seedFolder(root: string, name: string, entries: Record<string, string>): string {
  const dir = join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  for (const [rel, content] of Object.entries(entries)) {
    const full = join(dir, rel)
    fs.mkdirSync(join(full, '..'), { recursive: true })
    fs.writeFileSync(full, content, 'utf-8')
  }
  return dir
}

afterEach(() => {
  vi.clearAllMocks()
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('syncSystemCodexResourcesIntoManagedHome realpath budget', () => {
  it('calls realpath twice per sync regardless of how many resources exist', async () => {
    const root = makeRoot()
    const sparseSource = seedFolder(root, 'source-1', {
      'AGENTS.md': 'sparse instructions\n'
    })
    const fullSource = seedFolder(root, 'source-9', {
      'skills/a/SKILL.md': 'skill\n',
      'hooks/h.sh': 'echo hi\n',
      'plugins/p/index.json': '{}\n',
      'plugin-state/s.json': '{}\n',
      'profile-v2/p.json': '{}\n',
      'themes/t.json': '{}\n',
      'prompts/p.md': 'prompt\n',
      [`${CODEX_BUNDLED_MARKETPLACES_ENTRY}/openai-bundled/manifest.json`]: '{}\n',
      'AGENTS.md': 'full instructions\n'
    })
    const sparseManaged = join(root, 'managed-1')
    const fullManaged = join(root, 'managed-9')
    const wslManaged = join(root, 'managed-wsl')
    fs.mkdirSync(sparseManaged, { recursive: true })
    fs.mkdirSync(fullManaged, { recursive: true })

    clearRealpathCounts()
    await syncSystemCodexResourcesIntoManagedHome(sparseManaged, sparseSource)
    expect(totalRealpathCalls()).toBe(2)
    expect(fs.readFileSync(join(sparseManaged, 'AGENTS.md'), 'utf-8')).toBe('sparse instructions\n')

    clearRealpathCounts()
    await syncSystemCodexResourcesIntoManagedHome(fullManaged, fullSource)
    expect(totalRealpathCalls()).toBe(2)
    expect(fs.lstatSync(join(fullManaged, 'skills')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(join(fullManaged, 'AGENTS.md'), 'utf-8')).toBe('full instructions\n')

    clearRealpathCounts()
    await syncSystemCodexResourcesIntoManagedHome(fullManaged, fullSource)
    expect(totalRealpathCalls()).toBe(2)

    clearRealpathCounts()
    await syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: fullSource,
      managedHomePath: wslManaged
    })
    expect(totalRealpathCalls()).toBe(2)
    expect(fs.readFileSync(join(wslManaged, 'AGENTS.md'), 'utf-8')).toBe('full instructions\n')
  })
})
