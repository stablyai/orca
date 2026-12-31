import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { museHookService } from './hook-service'

let home = ''
let settingsPath = ''

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-muse-remote-'))
  settingsPath = join(home, '.config', 'muse', 'settings.json')
  mkdirSync(dirname(settingsPath), { recursive: true })
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

/** Runs the install while the user saves `saves[n]` just before Orca's nth settings write. */
async function installDuringSaves(saves: string[]) {
  const pending = [...saves]
  const status = await museHookService.installRemote(
    localDiskSftp({
      home,
      onBeforeWrite: (path) => {
        const save = dirname(path) === dirname(settingsPath) ? pending.shift() : undefined
        if (save !== undefined) {
          writeFileSync(settingsPath, save)
        }
      }
    }),
    home
  )
  return { state: status.state, detail: status.detail, text: readFileSync(settingsPath, 'utf8') }
}

it.each([
  ['existing settings', '{ "schema_version": 1, "model": "old" }\n'],
  ['no settings file', null]
])('keeps settings saved while Orca installs over %s', async (_name, before) => {
  if (before !== null) {
    writeFileSync(settingsPath, before)
  }

  const result = await installDuringSaves(['{ "schema_version": 1, "model": "new" }\n'])

  expect(result.state).toBe('installed')
  expect(JSON.parse(result.text)).toMatchObject({
    model: 'new',
    managed_hooks_path: `${home}/.orca/agent-hooks/muse-hooks.json`
  })
})

it('leaves a managed hooks path the user saves meanwhile', async () => {
  const own = '{ "schema_version": 1, "managed_hooks_path": "/home/me/hooks.json" }\n'
  writeFileSync(settingsPath, '{ "schema_version": 1 }\n')

  expect(await installDuringSaves([own])).toMatchObject({ state: 'not_installed', text: own })
})

it('reports an error and keeps the last save when settings keep changing', async () => {
  const saves = [1, 2, 3].map((save) => `{ "schema_version": 1, "save": ${save} }\n`)
  writeFileSync(settingsPath, '{ "schema_version": 1 }\n')

  const result = await installDuringSaves(saves)

  expect(result).toMatchObject({ state: 'error', text: saves[2] })
  expect(result.detail).toContain('kept changing while Orca updated it')
})
