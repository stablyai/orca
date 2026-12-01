import { describe, expect, it } from 'vitest'
import { createClaudeAccountRefusals } from './claude-account-refusals'

const REFUSAL =
  "Error: --plugin-dir, CLAUDE_CODE_PLUGIN_DIRS are disabled by your organization's managed settings (disableSideloadFlags)"

describe('claude account refusals', () => {
  it('holds a slot until the probe child closes and lets removal wait out a running probe', async () => {
    const children = new Map<string, (output: string) => void>()
    const refusals = createClaudeAccountRefusals({
      probe: (_host, { folder }) => new Promise((resolve) => children.set(folder, resolve)),
      folderExists: async () => true,
      now: () => 0
    })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    refusals.ensureProbed('local', { folder: '/a', explicit: true }, '/view')
    refusals.ensureProbed('local', { folder: '/b', explicit: true }, '/view')
    refusals.ensureProbed('local', { folder: '/c', explicit: true }, '/view')
    refusals.ensureProbed('local', { folder: '/a', explicit: true }, '/view')
    await settle()
    expect([...children.keys()]).toEqual(['/a', '/b'])

    let removed = false
    const removal = refusals.forget('local', '/a').then(() => (removed = true))
    await settle()
    expect(removed).toBe(false)

    children.get('/a')?.(REFUSAL)
    await removal
    await settle()
    expect([...children.keys()]).toEqual(['/a', '/b', '/c'])
    expect(refusals.isRefused('local', '/a')).toBe(false)

    children.get('/b')?.(REFUSAL)
    await settle()
    expect(refusals.refusedFolders('local')).toEqual(['/b'])
  })
})

describe('claude account refusals after removal', () => {
  it('never starts a probe for a forgotten account and keeps a newer refusal over an inconclusive probe', async () => {
    let folderChecked: (exists: boolean) => void = () => {}
    const started: string[] = []
    const children = new Map<string, (output: string | null) => void>()
    const refusals = createClaudeAccountRefusals({
      probe: (_host, { folder }) => {
        started.push(folder)
        return new Promise((resolve) => children.set(folder, resolve))
      },
      folderExists: (_host, folder) =>
        folder === '/slow'
          ? new Promise((resolve) => (folderChecked = resolve))
          : Promise.resolve(true),
      now: () => 0
    })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    refusals.ensureProbed('local', { folder: '/slow', explicit: true }, '/view')
    refusals.ensureProbed('local', { folder: '/b', explicit: true }, '/view')
    await settle()
    // Bounded removal wait elapses while the folder check is still pending.
    const removal = refusals.forget('local', '/slow')
    folderChecked(true)
    await removal
    await settle()
    expect(started).toEqual(['/b'])

    refusals.recordRefused('local', '/b')
    children.get('/b')?.(null)
    await settle()
    expect(refusals.isRefused('local', '/b')).toBe(true)

    // Once removal settles, the account is a normal one again.
    refusals.ensureProbed('local', { folder: '/slow', explicit: true }, '/view')
    folderChecked(true)
    await settle()
    expect(started).toEqual(['/b', '/slow'])
  })

  it('starts no queued or new probe after quit', async () => {
    const started: string[] = []
    const children = new Map<string, (output: string) => void>()
    const refusals = createClaudeAccountRefusals({
      probe: (_host, { folder }) => {
        started.push(folder)
        return new Promise((resolve) => children.set(folder, resolve))
      },
      folderExists: async () => true,
      now: () => 0
    })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    for (const folder of ['/a', '/b', '/c', '/d']) {
      refusals.ensureProbed('local', { folder, explicit: true }, '/view')
    }
    await settle()
    refusals.dispose()
    refusals.ensureProbed('local', { folder: '/e', explicit: true }, '/view')
    children.get('/a')?.(REFUSAL)
    children.get('/b')?.(REFUSAL)
    await settle()
    // Only the two that had started before quit ever ran.
    expect(started).toEqual(['/a', '/b'])
  })
})
