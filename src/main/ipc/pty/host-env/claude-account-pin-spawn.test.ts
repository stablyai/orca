import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  encodeClaudeAccountPin,
  type ClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-account-pin'
import { appliesHostClaudePin } from './claude-account-pin-spawn'

describe('appliesHostClaudePin', () => {
  const temps: string[] = []

  afterEach(async () => {
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it("applies a pin only on this host, and a folder pin only while its account's folder is there", async () => {
    const folder = await mkdtemp(join(tmpdir(), 'orca-claude-pin-spawn-'))
    temps.push(folder)
    const file = join(folder, 'not-a-folder')
    await writeFile(file, '')
    const env = (pin: ClaudeAccountPin) => ({
      [CLAUDE_ACCOUNT_PIN_ENV]: encodeClaudeAccountPin(pin)
    })
    const host = { connectionId: null, runtime: 'host' } as const
    const folderPin = (configDir: string) => env({ kind: 'config-dir', configDir })

    expect(await appliesHostClaudePin(folderPin(folder), host)).toBe(true)
    expect(await appliesHostClaudePin(env({ kind: 'system-default' }), host)).toBe(true)
    // Removing an account deletes its folder; the terminal then takes the selection.
    expect(await appliesHostClaudePin(folderPin(join(folder, 'removed')), host)).toBe(false)
    expect(await appliesHostClaudePin(folderPin(file), host)).toBe(false)
    expect(await appliesHostClaudePin({}, host)).toBe(false)
    expect(
      await appliesHostClaudePin(folderPin(folder), { connectionId: 'ssh-1', runtime: 'host' })
    ).toBe(false)
    expect(await appliesHostClaudePin(folderPin(folder), { runtime: 'wsl' })).toBe(false)
  })
})
