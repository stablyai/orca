import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commandCodeHookService } from '../../../command-code/hook-service'
import { cursorHookService } from '../../../cursor/hook-service'
import { geminiHookService } from '../../../gemini/hook-service'
import { applyAgentStatusHooksEnabled } from '../managed-agent-hook-controls'

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: vi.fn<() => string>()
}))

describe.each([
  { name: 'Cursor', service: cursorHookService },
  { name: 'Gemini', service: geminiHookService },
  { name: 'Command Code', service: commandCodeHookService }
])('$name JSON hook removal', ({ service }) => {
  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), 'hook-removal-'))
    vi.mocked(homedir).mockReturnValue(home)
    return () => rmSync(home, { recursive: true, force: true })
  })

  it('leaves a missing config and backup absent', () => {
    const { configPath } = service.remove()
    expect(existsSync(configPath)).toBe(false)
    expect(existsSync(`${configPath}.bak`)).toBe(false)
  })

  it('leaves no config when switched off before the queued install runs', async () => {
    const { agent, configPath } = service.getStatus()
    const agents = [agent]
    let enabled = true
    const install = applyAgentStatusHooksEnabled(
      true,
      {
        agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: agents }
      },
      { agents, shouldContinue: () => enabled }
    )
    enabled = false
    const remove = applyAgentStatusHooksEnabled(
      false,
      {
        agentStatusHooksEnabled: false,
        agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: [] }
      },
      { agents }
    )
    await Promise.all([install, remove])
    expect(existsSync(configPath)).toBe(false)
  })

  it('preserves unrelated config bytes and the previous backup', () => {
    const { configPath } = service.getStatus()
    mkdirSync(dirname(configPath), { recursive: true })
    const user = '{"hooks":{"custom":[]},"theme":"dark"}'
    writeFileSync(configPath, user)
    writeFileSync(`${configPath}.bak`, 'prior')
    service.remove()
    expect(readFileSync(configPath, 'utf8')).toBe(user)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe('prior')
  })

  it('restores user settings after a crash blanks the first install', () => {
    const { configPath } = service.getStatus()
    mkdirSync(dirname(configPath), { recursive: true })
    const user = { theme: 'dark', hooks: { custom: [{ command: 'echo user' }] } }
    writeFileSync(configPath, JSON.stringify(user))
    expect(service.install().state).toBe('installed')
    writeFileSync(configPath, Buffer.alloc(readFileSync(configPath).length))

    service.remove()
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(user)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe(JSON.stringify(user))
  })

  it('backs up removed hooks and does not recreate the config after a move', () => {
    const { configPath, state } = service.install()
    expect(state).toBe('installed')
    const installed = readFileSync(configPath, 'utf8')
    service.remove()
    expect(JSON.parse(readFileSync(configPath, 'utf8')).hooks).toEqual({})
    renameSync(configPath, `${configPath}.moved`)
    service.remove()
    expect(existsSync(configPath)).toBe(false)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe(installed)
  })
})
