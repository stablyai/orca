import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsUpdate } from '../../shared/rpc-contract/client-ui/client-settings-params'
import {
  runSimulatorBootCommand,
  setConfiguredSimulatorBootCommand
} from './simulator-boot-command'

const UDID = '6F1C2A3B-4D5E-4F60-8172-93A4B5C6D7E8'

describe('iOS simulator boot command', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca boot command '))
  })
  afterEach(() => {
    setConfiguredSimulatorBootCommand(null)
    rmSync(dir, { recursive: true, force: true })
  })

  function configureScript(source: string, extraArgs = ''): void {
    const script = join(dir, 'boot.cjs')
    writeFileSync(script, source)
    setConfiguredSimulatorBootCommand(`"${process.execPath}" "${script}" ${extraArgs}`)
  }

  it('passes shell syntax literally and the UDID as its own last argument', async () => {
    const output = join(dir, 'argv.json')
    configureScript(
      `require('fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)))`,
      `'a b' $(whoami) ; && $HOME`
    )

    await runSimulatorBootCommand(UDID)

    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual([
      'a b',
      '$(whoami)',
      ';',
      '&&',
      '$HOME',
      UDID
    ])
  })

  it("rejects with the command's own error when it refuses to boot", async () => {
    configureScript(`console.error('a simulator is already running'); process.exit(3)`)

    await expect(runSimulatorBootCommand(UDID)).rejects.toMatchObject({
      code: 'emulator_helper_failed',
      message: expect.stringContaining('a simulator is already running')
    })
  })

  it('cannot be set by a paired client', () => {
    expect(SettingsUpdate.safeParse({ nativeChatAutoName: true }).success).toBe(true)
    expect(SettingsUpdate.safeParse({ iosSimulatorBootCommand: '/bin/sh' }).success).toBe(false)
  })
})
