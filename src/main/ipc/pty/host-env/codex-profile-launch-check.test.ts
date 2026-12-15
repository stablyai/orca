import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { assertCodexProfileFileForLaunch } from './codex-profile-launch-check'

let home: string | undefined
afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

// Another program's `-p` is not a Codex profile, so it must not refuse a launch that names none.
it.skipIf(process.platform === 'win32')(
  'checks only the profile the Codex command itself names',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    const check = (launchCommand: string) =>
      assertCodexProfileFileForLaunch({ launchCommand, selectedCodexHomePath: home!, env: {} })
    await expect(check('nix-shell -p codex --run codex')).resolves.toBeUndefined()
    await expect(check("codex '--profile' 'local'")).rejects.toThrow(
      /Codex profile "local" was not found/
    )
    await writeFile(join(home, 'local.config.toml'), 'model = "m"\n')
    await expect(check("codex '--profile' 'local'")).resolves.toBeUndefined()
  }
)
