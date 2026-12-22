import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { findZcodeDesktopBundle } from './zcode-windows-desktop'

it('skips a partial per-user ZCode update and never mixes files across Windows installations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-zcode-desktop-'))
  const user = join(root, 'Local')
  const system = join(root, 'Program Files')
  const host = { LOCALAPPDATA: user, ProgramFiles: system, ProgramW6432: system }
  const userScript = join(user, 'Programs', 'ZCode', 'resources', 'glm', 'zcode.cjs')
  const script = join(system, 'ZCode', 'resources', 'glm', 'zcode.cjs')
  const providers = join(system, 'ZCode', 'resources', 'config', 'provider', 'zcode-builtin.json')
  try {
    for (const file of [userScript, providers]) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, '')
    }
    expect(await findZcodeDesktopBundle(host)).toBeNull()
    await mkdir(dirname(script), { recursive: true })
    await writeFile(script, '')
    expect(await findZcodeDesktopBundle(host)).toEqual({ script, providers })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
