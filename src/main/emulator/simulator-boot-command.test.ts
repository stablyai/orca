import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsUpdate } from '../../shared/rpc-contract/client-ui/client-settings-params'
import { bootCommandErrorFor } from '../runtime/emulator/emulator-boot-command-error'
import {
  hasSimulatorBootCommand,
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

  it("shows the script's output only to callers on this computer", async () => {
    configureScript(`console.error('secret from the script'); process.exit(3)`)
    const error = await runSimulatorBootCommand(UDID).catch((reason: unknown) => reason)
    const shownTo = (context: Parameters<typeof bootCommandErrorFor>[0]): string =>
      String(bootCommandErrorFor(context, error))
    const share = { kind: 'bot-share', botId: 'bot', accountId: 'account' } as const

    expect(shownTo({ caller: { kind: 'desktop' } })).toContain('secret from the script')
    expect(shownTo({ caller: { kind: 'local-cli' } })).toContain('secret from the script')
    for (const remote of [
      { caller: { kind: 'paired-device', deviceId: 'phone' } as const },
      { caller: { kind: 'desktop' } as const, callerScope: share },
      {}
    ]) {
      expect(shownTo(remote)).toContain('exit code 3')
      expect(shownTo(remote)).not.toContain('secret')
    }
  })

  it.each([
    { command: `"/bin/echo`, reason: 'unclosed quote' },
    { command: `/bin/echo 'a b`, reason: 'unclosed quote' },
    { command: 'echo hi', reason: 'full path' },
    { command: './echo', reason: 'full path' },
    { command: `""`, reason: 'full path' }
  ])('refuses $command instead of booting another way', async ({ command, reason }) => {
    setConfiguredSimulatorBootCommand(command)

    expect(hasSimulatorBootCommand()).toBe(true)
    await expect(runSimulatorBootCommand(UDID)).rejects.toThrow(reason)
  })

  it('cannot be set by a paired client', () => {
    expect(SettingsUpdate.safeParse({ nativeChatAutoName: true }).success).toBe(true)
    expect(SettingsUpdate.safeParse({ iosSimulatorBootCommand: '/bin/sh' }).success).toBe(false)
  })
})
