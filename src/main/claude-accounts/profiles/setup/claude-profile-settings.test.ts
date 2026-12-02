import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syncClaudeProfileSettings } from './claude-profile-settings'

let dir: string
let base: string
let profile: string
let record: string

const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value))
const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
const sync = () => syncClaudeProfileSettings(base, profile, record)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-'))
  base = join(dir, 'base.json')
  profile = join(dir, 'profile.json')
  record = join(dir, 'record.json')
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('syncClaudeProfileSettings', () => {
  it('applies a nested ~/.claude edit without dropping the account’s sibling keys', () => {
    write(base, {
      permissions: { deny: ['Bash(rm:*)'] },
      modelSettings: { opus: { effortLevel: 'high' } },
      env: { A: '1' }
    })
    sync()
    write(profile, {
      env: { A: '1' },
      permissions: { deny: ['Bash(rm:*)'], allow: ['Read'], defaultMode: 'acceptEdits' },
      modelSettings: { opus: { effortLevel: 'high' }, sonnet: { effortLevel: 'low' } }
    })
    write(base, {
      permissions: { deny: ['Bash(rm:*)', 'Artifact'] },
      modelSettings: { opus: { effortLevel: 'max' } },
      env: { A: '1', B: '2' }
    })
    sync()
    expect(read(profile)).toEqual({
      permissions: {
        deny: ['Bash(rm:*)', 'Artifact'],
        allow: ['Read'],
        defaultMode: 'acceptEdits'
      },
      modelSettings: { opus: { effortLevel: 'max' }, sonnet: { effortLevel: 'low' } },
      env: { A: '1', B: '2' }
    })
  })

  it('keeps account choices across a key reorder and removes keys ~/.claude deleted', () => {
    write(base, { model: 'sonnet', env: { A: '1', B: '2' }, hooks: { Stop: [] } })
    sync()
    write(profile, { env: { A: '1', B: '2' }, hooks: { Stop: [] } })
    write(base, { env: { B: '2', A: '1' }, model: 'sonnet' })
    sync()
    // `model` was reset in the account and ~/.claude did not change it; `hooks` was removed upstream.
    expect(read(profile)).toEqual({ env: { A: '1', B: '2' } })
  })

  it('keeps account keys when an empty ~/.claude object gains its first key', () => {
    write(base, { env: {} })
    sync()
    write(profile, { env: { ACCOUNT_ONLY: '1' } })
    write(base, { env: { BASE: '1' } })
    sync()
    expect(read(profile)).toEqual({ env: { ACCOUNT_ONLY: '1', BASE: '1' } })
  })

  it('holds policy keys to ~/.claude even after the account changed them', () => {
    write(base, { enableArtifact: false, permissions: { deny: ['Artifact'] } })
    sync()
    write(profile, { enableArtifact: true, permissions: { deny: ['Own'] } })
    sync()
    expect(read(profile)).toEqual({
      enableArtifact: false,
      permissions: { deny: ['Artifact', 'Own'] }
    })
    write(base, { enableArtifact: false })
    sync()
    // The ~/.claude rule went; the account's own rule stays.
    expect(read(profile)).toEqual({ enableArtifact: false, permissions: { deny: ['Own'] } })
  })

  it('reads records from before nested merging and writes one earlier builds still read', () => {
    const topLevel = (settings: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(settings).map(([key, value]) => [
          key,
          createHash('sha256').update(JSON.stringify(value)).digest('hex')
        ])
      )
    const settings = { model: 'opus', env: { A: '1', URL: 'old' } }
    write(base, settings)
    write(record, topLevel(settings))
    write(profile, { model: 'haiku', env: { A: '1', URL: 'old' } })
    write(base, { model: 'opus', env: { A: '1', B: '2' } })
    sync()
    // A changed group is replaced whole, as before, so the deleted URL goes too.
    expect(read(profile)).toEqual({ model: 'haiku', env: { A: '1', B: '2' } })
    expect(read(record)).toMatchObject(topLevel({ model: 'opus', env: { A: '1', B: '2' } }))
  })

  it('keeps the account’s own deny rules when migrating from an old record', () => {
    write(base, { permissions: { deny: ['Base'] } })
    write(record, {
      permissions: createHash('sha256')
        .update(JSON.stringify({ deny: ['Base'] }))
        .digest('hex')
    })
    write(profile, { permissions: { deny: ['Base', 'Account'] } })
    write(base, { permissions: { deny: ['Base', 'New'] } })
    sync()
    expect(read(profile)).toEqual({ permissions: { deny: ['Base', 'New', 'Account'] } })
    sync()
    expect(read(profile)).toEqual({ permissions: { deny: ['Base', 'New', 'Account'] } })
  })

  it('never writes a __proto__ key through to a prototype', () => {
    write(base, {})
    sync()
    write(profile, {})
    writeFileSync(base, '{"__proto__":{"polluted":"yes"}}')
    sync()
    const probe: Record<string, unknown> = {}
    expect(probe.polluted).toBeUndefined()
  })

  it('keeps an account’s own theme while ~/.claude holds the theme Orca selected', () => {
    write(base, { theme: 'dark', model: 'opus' })
    sync()
    write(profile, { theme: 'light-daltonized', model: 'opus' })
    write(base, { theme: 'custom:orca', model: 'opus' })
    sync()
    expect(read(profile)).toEqual({ theme: 'light-daltonized', model: 'opus' })
    // Orca releasing the theme is not an edit either: ~/.claude is back to what was last synced.
    write(base, { theme: 'dark', model: 'opus' })
    sync()
    expect(read(profile)).toEqual({ theme: 'light-daltonized', model: 'opus' })
  })

  it('does not copy the theme Orca selected into a new account', () => {
    write(base, { theme: 'custom:orca', model: 'opus' })
    sync()
    expect(read(profile)).toEqual({ model: 'opus' })
  })
})
