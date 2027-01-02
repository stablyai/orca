import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readDeclaredRepoAppearance } from './repo-appearance-declaration'

it('keeps declared icons within the repository, including through symlinks', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-appearance-'))
  const root = join(parent, 'repo')
  const outside = join(parent, 'outside')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64'
  )
  try {
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(outside, 'logo.png'), png)
    await writeFile(join(root, 'logo.png'), png)
    await writeFile(join(root, 'orca.yaml'), 'icon: ./logo.png\nbadgeColor: "#ABC"\n')
    expect(await readDeclaredRepoAppearance(root)).toMatchObject({
      repoIcon: { type: 'image', source: 'file', label: 'logo.png' },
      badgeColor: '#aabbcc'
    })
    await writeFile(join(root, 'orca.yaml'), 'icon: lucide:Server\n')
    expect(await readDeclaredRepoAppearance(root)).toEqual({
      repoIcon: { type: 'lucide', name: 'Server' }
    })
    await writeFile(join(root, 'orca.yaml'), 'icon: lucide:Fish\nbadgeColor: "#ABC"\n')
    expect(await readDeclaredRepoAppearance(root)).toEqual({ badgeColor: '#aabbcc' })
    await writeFile(join(root, 'orca.yaml'), 'icon: ../outside/logo.png\n')
    expect(await readDeclaredRepoAppearance(root)).toEqual({})
    await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    await writeFile(join(root, 'orca.yaml'), 'icon: ./linked/logo.png\n')
    expect(await readDeclaredRepoAppearance(root)).toEqual({})
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
