import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  noteMuseEffortRecord,
  readMuseStartingEffort,
  settleMuseEffortChange,
  type MuseLiveEffort
} from './muse-live-effort'

const TEN_AM_S = Date.UTC(2026, 11, 24, 10) / 1000

it('takes only the effort this Muse session runs from settings every session shares', async () => {
  const root = mkdtempSync(join(tmpdir(), 'muse-effort-'))
  vi.stubEnv('XDG_CONFIG_HOME', root)
  mkdirSync(join(root, 'muse'))
  const path = join(root, 'muse', 'settings.json')
  const save = (general: string, forModel: string | undefined, atSeconds: number) => {
    const model_reasoning_efforts = forModel ? { m1: forModel } : undefined
    writeFileSync(path, JSON.stringify({ reasoning_effort: general, model_reasoning_efforts }))
    utimesSync(path, atSeconds, atSeconds)
  }
  const runEffortCommand = async (effort: MuseLiveEffort, atSeconds: number) => {
    const payload = { kind: 'command_invoked', record: { command: '/effort' } }
    noteMuseEffortRecord(effort, { recorded_at: atSeconds * 1_000_000, payload })
    await settleMuseEffortChange(effort, 'm1')
  }
  try {
    const effort: MuseLiveEffort = {}
    save('high', undefined, TEN_AM_S)
    await readMuseStartingEffort(effort, 'm1')
    expect(effort.value).toBe('high')

    // The picker was cancelled here; another session saved earlier, then another much later.
    save('high', 'low', TEN_AM_S + 60)
    await runEffortCommand(effort, TEN_AM_S + 100)
    expect(effort.value).toBe('high')
    save('high', 'low', TEN_AM_S + 900)
    await runEffortCommand(effort, TEN_AM_S + 200)
    expect(effort.value).toBe('high')

    save('high', 'xhigh', TEN_AM_S + 1006)
    await runEffortCommand(effort, TEN_AM_S + 1000)
    expect(effort.value).toBe('xhigh')

    // `--reasoning-effort` runs over the model's own level, so this pair does not say which one runs.
    const next: MuseLiveEffort = {}
    save('medium', 'low', TEN_AM_S)
    await readMuseStartingEffort(next, 'm1')
    expect(next.value).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
