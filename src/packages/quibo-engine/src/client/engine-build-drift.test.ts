import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseEngineBuild, readEngineBuild } from '../api/engine-build'
import { compareEngineBuild } from './engine-build-drift'

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)
const engineAt = (commit: string, commitTime: string, version = '1.4.214') => ({
  version,
  commit,
  commitTime
})

describe('engine build in /connect', () => {
  it('reads the stamp and drops fields that are not text', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'engine-build-')), 'build-info.json')
    writeFileSync(file, JSON.stringify({ version: '1.4.214', commit: OLD, builtAt: 7, extra: 'x' }))
    expect(readEngineBuild(file)).toEqual({ version: '1.4.214', commit: OLD })
  })

  it('treats a missing or empty stamp, as from an engine before Q-384, as unknown', () => {
    expect(readEngineBuild(join(tmpdir(), 'no-such-dir', 'build-info.json'))).toBeUndefined()
    expect(parseEngineBuild(undefined)).toBeUndefined()
    expect(parseEngineBuild({ commit: ' ' })).toBeUndefined()
    expect(compareEngineBuild(parseEngineBuild(undefined), { packaged: true })).toEqual({
      kind: 'unknown'
    })
  })
})

describe('compareEngineBuild', () => {
  const app = { ...engineAt(NEW, '2026-12-21T10:00:00Z'), packaged: true }

  it('is current when the engine runs the app commit', () => {
    expect(compareEngineBuild(engineAt(NEW, '2026-12-21T10:00:00Z'), app).kind).toBe('current')
  })

  it('warns when the engine commit is older at the same version (the 21 Dec case)', () => {
    const drift = compareEngineBuild(engineAt(OLD, '2026-12-18T10:00:00Z'), app)
    expect(drift).toEqual({
      kind: 'older',
      message: `The engine runs older code (1.4.214 ${OLD.slice(0, 12)}) than this Quibo (1.4.214 ${NEW.slice(0, 12)}): update the engine`
    })
  })

  it('lets the version decide over commit time', () => {
    expect(compareEngineBuild(engineAt(OLD, '2026-12-22T10:00:00Z', '1.4.9'), app).kind).toBe(
      'older'
    )
    expect(compareEngineBuild(engineAt(OLD, '2026-12-01T10:00:00Z', '1.5.0'), app).kind).toBe(
      'current'
    )
  })

  it('does not warn a packaged app about a newer engine', () => {
    expect(compareEngineBuild(engineAt(OLD, '2026-12-22T10:00:00Z'), app).kind).toBe('current')
  })

  it('warns a source install whenever the engine runs another commit than its checkout', () => {
    const source = { ...app, packaged: false }
    expect(compareEngineBuild(engineAt(OLD, '2026-12-22T10:00:00Z'), source).kind).toBe('differs')
    expect(compareEngineBuild({ commit: OLD }, { commit: NEW, packaged: false }).kind).toBe(
      'differs'
    )
  })
})
