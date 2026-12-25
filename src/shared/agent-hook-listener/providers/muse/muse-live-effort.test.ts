import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  noteMuseEffortRecord,
  readMuseStartingEffort,
  type MuseLiveEffort
} from './muse-live-effort'

const runEffortCommand = (effort: MuseLiveEffort) =>
  noteMuseEffortRecord(effort, {
    payload: { kind: 'command_invoked', record: { command: '/effort' } }
  })
const logEffort = (effort: MuseLiveEffort, effective: string) =>
  noteMuseEffortRecord(effort, {
    payload: { kind: 'reasoning_effort_reconfigure', record: { effective } }
  })

it('takes a starting effort from settings only when they say which level runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'muse-effort-'))
  vi.stubEnv('XDG_CONFIG_HOME', root)
  mkdirSync(join(root, 'muse'))
  const startWith = async (forModel: string | undefined) => {
    const model_reasoning_efforts = forModel ? { m1: forModel } : undefined
    writeFileSync(
      join(root, 'muse', 'settings.json'),
      JSON.stringify({ reasoning_effort: 'high', model_reasoning_efforts })
    )
    const effort: MuseLiveEffort = {}
    await readMuseStartingEffort(effort, 'm1')
    return effort.value
  }
  try {
    expect(await startWith(undefined)).toBe('high')
    // `--reasoning-effort` runs over the model's own level, so this pair does not say which one runs.
    expect(await startWith('low')).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

it('follows only the effort this Muse session logs', () => {
  const effort: MuseLiveEffort = {}
  logEffort(effort, 'high')
  runEffortCommand(effort)
  expect(effort.value).toBe('high')
  runEffortCommand(effort)
  logEffort(effort, 'x_high')
  expect(effort.value).toBe('xhigh')

  // A Muse that logs only the command does not say whether the picker was confirmed.
  const unlogged: MuseLiveEffort = { value: 'high' }
  runEffortCommand(unlogged)
  expect(unlogged.value).toBeNull()
})
