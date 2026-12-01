import { describe, expect, it } from 'vitest'
import { createClaudeAccountRefusals } from './claude-account-refusals'

const REFUSAL =
  "Error: --plugin-dir, CLAUDE_CODE_PLUGIN_DIRS are disabled by your organization's managed settings (disableSideloadFlags)"

describe('claude account refusals', () => {
  it('holds a slot until the probe child closes and lets removal wait out a running probe', async () => {
    const children = new Map<string, (output: string) => void>()
    const refusals = createClaudeAccountRefusals({
      probe: (_host, folder) => new Promise((resolve) => children.set(folder, resolve)),
      folderExists: async () => true,
      now: () => 0
    })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    refusals.ensureProbed('local', '/a', '/view')
    refusals.ensureProbed('local', '/b', '/view')
    refusals.ensureProbed('local', '/c', '/view')
    refusals.ensureProbed('local', '/a', '/view')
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
