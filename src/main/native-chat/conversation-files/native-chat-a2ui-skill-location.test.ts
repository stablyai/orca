import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ packaged: false, appPath: '', devRoot: '' }))

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ isPackaged: () => state.packaged, getAppPath: () => state.appPath })
}))
vi.mock('../../worker-threads/worker-thread-entry-path', () => ({
  currentWorkerEntryLayout: () => ({}),
  resolveDevCheckoutRoot: () => state.devRoot
}))

const PLUGIN_DIR_NAME = 'native-chat-a2ui'

// The resolver caches found locations module-globally, so each case loads a fresh one.
async function loadResolver() {
  vi.resetModules()
  return import('./native-chat-a2ui-skill-location')
}

async function plantPlugin(
  dir: string,
  parts: { manifest?: boolean; skill?: boolean } = {}
): Promise<void> {
  const { manifest = true, skill = true } = parts
  if (manifest) {
    await mkdir(join(dir, '.claude-plugin'), { recursive: true })
    await writeFile(join(dir, '.claude-plugin', 'plugin.json'), '{}\n')
  }
  if (skill) {
    await mkdir(join(dir, 'skills', 'orca-a2ui'), { recursive: true })
    await writeFile(join(dir, 'skills', 'orca-a2ui', 'SKILL.md'), '# orca-a2ui\n')
  }
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'a2ui-skill-location-'))
  state.packaged = false
  state.appPath = join(root, 'app')
  state.devRoot = join(root, 'dev-checkout')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('resolves a complete plugin dir', async () => {
  const pluginDir = join(root, PLUGIN_DIR_NAME)
  await plantPlugin(pluginDir)
  const { resolveNativeChatA2uiSkillLocation } = await loadResolver()
  expect(await resolveNativeChatA2uiSkillLocation([pluginDir])).toEqual({
    pluginDir,
    skillsRoot: join(pluginDir, 'skills')
  })
})

it('skips a plugin dir with no SKILL.md', async () => {
  const pluginDir = join(root, PLUGIN_DIR_NAME)
  await plantPlugin(pluginDir, { skill: false })
  const { resolveNativeChatA2uiSkillLocation } = await loadResolver()
  expect(await resolveNativeChatA2uiSkillLocation([pluginDir])).toBeNull()
})

it('skips a plugin dir with no plugin.json', async () => {
  const pluginDir = join(root, PLUGIN_DIR_NAME)
  await plantPlugin(pluginDir, { manifest: false })
  const { resolveNativeChatA2uiSkillLocation } = await loadResolver()
  expect(await resolveNativeChatA2uiSkillLocation([pluginDir])).toBeNull()
})

it('honors injected candidates, skipping the incomplete ones', async () => {
  const empty = join(root, 'empty')
  await mkdir(empty)
  const complete = join(root, 'second')
  await plantPlugin(complete)
  const { resolveNativeChatA2uiSkillLocation } = await loadResolver()
  expect(await resolveNativeChatA2uiSkillLocation([empty, complete])).toEqual({
    pluginDir: complete,
    skillsRoot: join(complete, 'skills')
  })
})

it('resolves beside the app path when packaged, never the dev checkout plant', async () => {
  // The distinguishing fixture: the dev plant is complete, the app-path one is not. A packaged
  // install that fell back to the dev checkout would resolve; one that never does, returns null.
  await plantPlugin(join(state.devRoot, 'resources', PLUGIN_DIR_NAME))
  await plantPlugin(join(state.appPath, PLUGIN_DIR_NAME), { skill: false })
  state.packaged = true
  const { resolveNativeChatA2uiSkillLocation } = await loadResolver()
  expect(await resolveNativeChatA2uiSkillLocation()).toBeNull()
})

it('resolves the dev checkout plant under resources/', async () => {
  const plant = join(state.devRoot, 'resources', PLUGIN_DIR_NAME)
  await plantPlugin(plant)
  const { resolveNativeChatA2uiSkillLocation } = await loadResolver()
  expect(await resolveNativeChatA2uiSkillLocation()).toEqual({
    pluginDir: plant,
    skillsRoot: join(plant, 'skills')
  })
})
