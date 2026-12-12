import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deliverCommandCodeInstructions } from './command-code-instructions'

describe('Command Code standing instructions', () => {
  it('writes a per-chat mod that appends the exact instructions text', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'orca-command-code-instructions-'))
    try {
      const launch = await deliverCommandCodeInstructions.launch({
        text: 'Always end replies with "BANANA".',
        env: { HOME: join(folder, 'home') },
        cwd: folder,
        file: async () => '',
        folder: async () => '',
        emptyFolder: async () => folder,
        version: null
      })
      const modPath = join(folder, 'orca-instructions.ts')
      expect(launch?.args).toEqual(['--mod', modPath])
      const mod = await readFile(modPath, 'utf8')
      expect(mod).toContain('appendSystemPrompt')
      expect(mod).toContain(JSON.stringify('Always end replies with "BANANA".'))
      await launch?.release?.()
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('refuses delivery when Command Code disables every mod', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'orca-command-code-mod-disabled-'))
    try {
      await mkdir(join(folder, '.commandcode'), { recursive: true })
      await writeFile(
        join(folder, '.commandcode', 'settings.json'),
        JSON.stringify({ mods: { disableAll: true } })
      )
      const launch = await deliverCommandCodeInstructions.launch({
        text: 'These instructions must not be skipped silently.',
        env: { HOME: join(folder, 'home') },
        cwd: folder,
        file: async () => '',
        folder: async () => '',
        emptyFolder: async () => join(folder, 'mods'),
        version: null
      })
      expect(launch).toBeNull()
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('reads project settings from the git root, not the nested launch folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-command-code-git-root-'))
    try {
      const app = join(root, 'app')
      await mkdir(join(root, '.git'))
      await mkdir(app)
      await mkdir(join(root, '.commandcode'))
      await writeFile(
        join(root, '.commandcode', 'settings.json'),
        JSON.stringify({ mods: { disableAll: true } })
      )
      const launch = await deliverCommandCodeInstructions.launch({
        text: 'Instructions',
        env: { HOME: join(root, 'home') },
        cwd: app,
        file: async () => '',
        folder: async () => '',
        emptyFolder: async () => join(root, 'mods'),
        version: null
      })
      expect(launch).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('ignores a nested settings file when the git root has no mod disableAll', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-command-code-nested-settings-'))
    try {
      const app = join(root, 'app')
      await mkdir(join(root, '.git'))
      await mkdir(app)
      await mkdir(join(app, '.commandcode'))
      await writeFile(
        join(app, '.commandcode', 'settings.json'),
        JSON.stringify({ mods: { disableAll: true } })
      )
      const mods = join(root, 'mods')
      await mkdir(mods)
      const launch = await deliverCommandCodeInstructions.launch({
        text: 'Instructions',
        env: { HOME: join(root, 'home') },
        cwd: app,
        file: async () => '',
        folder: async () => '',
        emptyFolder: async () => mods,
        version: null
      })
      expect(launch?.args).toEqual(['--mod', join(mods, 'orca-instructions.ts')])
      await launch?.release?.()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
