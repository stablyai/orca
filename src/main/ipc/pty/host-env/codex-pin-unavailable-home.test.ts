import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pinnedAccountUnavailable } from '../../../providers/accounts/workspace-account-pin'
import { selectTerminalCodexHome } from './codex-pin-unavailable-home'

const dirs: string[] = []
function userData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codex-pin-unavailable-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const removedPin = async (): Promise<string | null> => {
  throw pinnedAccountUnavailable('codex')
}
const select = (launchesCodex: boolean, dir: string): Promise<string | null> =>
  selectTerminalCodexHome(removedPin, { runtime: 'host' }, {}, launchesCodex, () => dir)

describe('selectTerminalCodexHome', () => {
  it('opens other terminals on a CODEX_HOME Codex refuses, and still refuses Codex launches', async () => {
    const dir = userData()
    const home = await select(false, dir)
    expect(home).toBe(join(dir, 'codex-pinned-unavailable'))
    expect(statSync(home!).isFile()).toBe(true)

    await expect(select(true, dir)).rejects.toMatchObject({
      reason: 'pinnedAccountUnavailable'
    })
  })

  it('opens on a CODEX_HOME no folder can be made at when the placeholder cannot be written', async () => {
    const dir = userData()
    mkdirSync(join(dir, 'codex-pinned-unavailable'))
    const home = await select(false, dir)
    expect(home).not.toBe(join(dir, 'codex-pinned-unavailable'))
    expect(() => mkdirSync(home!, { recursive: true })).toThrow()
  })
})
