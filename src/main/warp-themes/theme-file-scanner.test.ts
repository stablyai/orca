import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { scanWarpThemeDirectory } from './theme-file-scanner'

vi.mock('electron', () => ({}))

it('reserves theme slots for palettes when scanning a Warp themes checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'warp-themes-'))
  try {
    const workflows = join(root, '.warp', 'workflows')
    await mkdir(workflows, { recursive: true })
    await mkdir(join(root, '.trunk'))
    await mkdir(join(root, 'standard'))
    await writeFile(join(workflows, 'run_themes_generator.yml'), 'command: generate')
    await writeFile(join(root, '.trunk', 'trunk.yaml'), 'version: 0.1')
    await writeFile(
      join(root, 'standard', 'night.yaml'),
      "background: '#111'\nforeground: '#fff'\nterminal_colors: {normal: {red: '#f00'}}"
    )

    const scan = await scanWarpThemeDirectory(root, undefined, { themeFileLimit: 1 })
    expect(scan.files.map((file) => file.label)).toEqual([join('standard', 'night.yaml')])
    expect(scan.skippedFiles).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
