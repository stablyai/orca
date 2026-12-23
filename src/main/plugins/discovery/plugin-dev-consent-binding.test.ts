import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pluginSessionHistoryInvocationSchema } from '../../../shared/plugins/commands/plugin-session-history'
import { assertPluginWorkerCommand } from '../commands/plugin-command-invocation'
import { pluginSessionHistoryRevision } from '../commands/plugin-session-history-revision'
import { PluginDevNestedWorktrees } from '../development/plugin-dev-nested-worktrees'
import { installPluginFromLocalPath } from '../installation/plugin-install'
import { discoverPlugins, isInvalidDiscoveredPlugin } from './plugin-discovery'

let root: string
let dir: string

const manifest = (key: string) => ({
  manifestVersion: 2,
  id: 'demo',
  publisher: 'acme',
  name: 'Demo',
  version: '0.1.0',
  engines: { orca: '>=1.4.246' },
  execution: 'trusted-worker',
  pluginApi: 1,
  main: 'worker.js',
  contributes: {
    commands: [{ id: 'demo.run', title: 'Run' }],
    keybindings: [{ command: 'demo.run', key }],
    vmRecipes: [{ path: 'recipes/vm.json' }]
  }
})

async function discoverPlugin(devPluginPaths: string[] = [dir]) {
  const [plugin] = await discoverPlugins({
    pluginsDir: join(root, 'installed'),
    devPluginPaths,
    hostVersion: '99.0.0',
    requiredPluginKeys: []
  })
  if (!plugin || isInvalidDiscoveredPlugin(plugin)) {
    throw new Error(`plugin did not load: ${plugin && 'error' in plugin ? plugin.error : ''}`)
  }
  return plugin
}

async function consentFingerprint(): Promise<string> {
  return (await discoverPlugin()).consentFingerprint
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-dev-consent-'))
  dir = join(root, 'plugin')
  await mkdir(join(dir, 'recipes'), { recursive: true })
  await writeFile(join(dir, 'orca-plugin.json'), JSON.stringify(manifest('CmdOrCtrl+Shift+9')))
  await writeFile(join(dir, 'worker.js'), 'export function activate() {}\n')
  await writeFile(join(dir, 'recipes', 'vm.json'), '{"create":"a"}')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('binds a dev folder approval to its shortcuts and recipes but not its worker code', async () => {
  const approved = await consentFingerprint()
  await writeFile(join(dir, 'worker.js'), 'export function activate() { console.log(1) }\n')
  expect(await consentFingerprint()).toBe(approved)

  await writeFile(join(dir, 'recipes', 'vm.json'), '{"create":"b"}')
  const recipeEdited = await consentFingerprint()
  expect(recipeEdited).not.toBe(approved)

  await writeFile(join(dir, 'orca-plugin.json'), JSON.stringify(manifest('CmdOrCtrl+Shift+8')))
  expect(await consentFingerprint()).not.toBe(recipeEdited)
})

it('binds history selections to the installed copy even when a dev folder overrides it', async () => {
  await writeFile(
    join(dir, 'orca-plugin.json'),
    JSON.stringify({
      ...manifest('CmdOrCtrl+Shift+9'),
      engines: { orca: '>=1.4.321' },
      capabilities: [{ kind: 'history:selection' }],
      contributes: { commands: [{ id: 'save', title: 'Save', sessionHistory: true }] }
    })
  )
  const result = await installPluginFromLocalPath({
    pluginsDir: join(root, 'installed'),
    sourcePath: dir,
    hostVersion: '99.0.0'
  })
  if (!result.ok) {
    throw new Error(result.error)
  }
  const installed = await discoverPlugin([])
  const selection = pluginSessionHistoryInvocationSchema.parse({
    revision: pluginSessionHistoryRevision(installed),
    historyToken: 'a'.repeat(64),
    sourcePath: '/fixture/example.jsonl',
    session: { hostId: 'local', agent: 'codex', sessionId: 'thread', workspaceId: null }
  })
  expect(assertPluginWorkerCommand(installed, 'save', selection).id).toBe('save')

  const dev = await discoverPlugin()
  expect(dev.pluginKey).toBe(installed.pluginKey)
  expect(pluginSessionHistoryRevision(dev)).toBeUndefined()
  await writeFile(join(dir, 'worker.js'), 'export function activate() { console.log(1) }\n')
  expect(() => assertPluginWorkerCommand(dev, 'save', selection)).toThrow(/cannot receive/)
  expect(assertPluginWorkerCommand(dev, 'save').id).toBe('save')
})

it('keeps worktrees that hold a worker, panel or recipe bound to the approval and watched', async () => {
  const base = manifest('CmdOrCtrl+Shift+9')
  const panels = [{ id: 'demo', title: 'Demo', entry: 'panel/index.html' }]
  await writeFile(
    join(dir, 'orca-plugin.json'),
    JSON.stringify({
      ...base,
      main: 'worker/index.js',
      contributes: { ...base.contributes, panels }
    })
  )
  const files = ['worker/index.js', 'panel/index.html', 'recipes/vm.json'].map((path) =>
    join(dir, path)
  )
  for (const file of files) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(join(dirname(file), '.git'), 'gitdir: ../.git/worktrees/part\n')
    await writeFile(file, '{"create":"a"}')
  }
  const approved = await consentFingerprint()
  await writeFile(join(dir, 'recipes', 'vm.json'), '{"create":"b"}')

  expect(await consentFingerprint()).not.toBe(approved)
  const edits = await new PluginDevNestedWorktrees(dir).pluginEdits(
    files.map((path) => ({ type: 'update', path }))
  )
  expect([...edits]).toEqual(files)
})
