import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SOURCE = resolve(__dirname, '../../../native/provider-exec/provider-exec.c')

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'provider exec --exec-exact',
  () => {
    let dir = ''
    let binary = ''

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), 'provider-exec-exact-'))
      binary = join(dir, 'orca-provider-exec')
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [
        '-std=c11',
        '-O2',
        SOURCE,
        '-o',
        binary
      ])
    })

    afterAll(async () => {
      await rm(dir, { recursive: true, force: true })
    })

    it('runs the exact file with its argv and environment and reports its exit status', async () => {
      const script = join(dir, 'prog')
      await writeFile(script, '#!/bin/sh\nprintf "%s|%s|%s" "$1" "$2" "$EXACT_ENV"\nexit 7\n')
      await chmod(script, 0o755)
      const run = spawnSync(binary, ['--exec-exact', '--', script, 'a b', ''], {
        env: { EXACT_ENV: 'kept' },
        encoding: 'utf8'
      })
      expect(run.stdout).toBe('a b||kept')
      expect(run.status).toBe(7)
    })

    it('drops the SHELL a terminal library inserted only when told the prepared environment had none', async () => {
      const script = join(dir, 'shell-env')
      await writeFile(
        script,
        '#!/bin/sh\nprintf "%s|%s" "${SHELL-unset}" "${ORCA_EXEC_EXACT_UNSET_SHELL-unset}"\n'
      )
      await chmod(script, 0o755)
      const run = (env: NodeJS.ProcessEnv) =>
        spawnSync(binary, ['--exec-exact', '--', script], { env, encoding: 'utf8' }).stdout
      expect(run({ SHELL: '/bin/zsh', ORCA_EXEC_EXACT_UNSET_SHELL: '1' })).toBe('unset|unset')
      expect(run({ SHELL: '/bin/zsh' })).toBe('/bin/zsh|unset')
    })

    it('never hands a file the kernel cannot run to a shell', async () => {
      const marker = join(dir, 'ran')
      const noShebang = join(dir, 'no-shebang')
      // execvp would retry this as a /bin/sh script on ENOEXEC and create the marker.
      await writeFile(noShebang, `touch '${marker}'\n`)
      await chmod(noShebang, 0o755)
      const run = spawnSync(binary, ['--exec-exact', '--', noShebang], { encoding: 'utf8' })
      expect(run.status).toBe(127)
      expect(existsSync(marker)).toBe(false)
    })

    it('refuses a relative program instead of searching PATH', () => {
      const run = spawnSync(binary, ['--exec-exact', '--', 'sh', '-c', 'exit 0'], {
        encoding: 'utf8'
      })
      expect(run.status).toBe(64)
    })
  }
)
