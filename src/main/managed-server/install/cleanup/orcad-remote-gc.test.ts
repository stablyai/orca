// Deleting a slot takes the program files of an older terminal daemon that is still running from it.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform'
import { emptyOrcadActivationRecord } from '../../activation/orcad-activation-record'
import { createLocalOrcadHostTransport } from '../orcad-local-host-transport'
import { gcOldOrcadVersions } from './orcad-remote-gc'

it.skipIf(process.platform === 'win32')(
  'keeps a slot while an unreported daemon runs from it, then removes it',
  async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'orcad-gc-')))
    const slot = (version: string) => join(home, '.orca-remote', `orcad-${version}`)
    for (const version of ['1.0.0+aaaaaaaaaaaa', '2.0.0+bbbbbbbbbbbb', '3.0.0+cccccccccccc']) {
      mkdirSync(slot(version), { recursive: true })
      writeFileSync(join(slot(version), '.install-complete'), '')
      writeFileSync(join(slot(version), 'daemon-entry.js'), 'setInterval(() => {}, 1000)')
    }
    const oldest = slot('1.0.0+aaaaaaaaaaaa')
    const daemon = spawn(process.execPath, [join(oldest, 'daemon-entry.js')], { stdio: 'ignore' })
    const collect = () =>
      gcOldOrcadVersions({
        conn: createLocalOrcadHostTransport(),
        host: getRemoteHostPlatform('linux-x64'),
        remoteHome: home,
        userDataDir: join(home, '.orca'),
        currentDirAbsPath: slot('3.0.0+cccccccccccc'),
        record: { ...emptyOrcadActivationRecord(), active: '3.0.0+cccccccccccc' },
        liveDaemonVersion: '3.0.0+cccccccccccc'
      })
    try {
      await once(daemon, 'spawn')
      expect(await collect()).toBe(false)
      expect(existsSync(join(oldest, 'daemon-entry.js'))).toBe(true)
      expect(existsSync(slot('2.0.0+bbbbbbbbbbbb'))).toBe(false)

      daemon.kill('SIGKILL')
      await once(daemon, 'exit')
      expect(await collect()).toBe(true)
      expect(existsSync(oldest)).toBe(false)
    } finally {
      daemon.kill('SIGKILL')
      rmSync(home, { recursive: true, force: true })
    }
  }
)
