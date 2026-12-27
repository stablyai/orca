import { describe, expect, it } from 'vitest'
import { RuntimeJjCommands } from '../runtime/integrations/git/runtime-jj-commands'
import { jjWritesEnabled } from './jj-write-authorization'

describe('jj write authorization', () => {
  it('allows jj writes only when the host setting is exactly on', () => {
    expect(jjWritesEnabled(() => ({ experimentalJujutsu: true }))).toBe(true)
    expect(jjWritesEnabled(() => ({ experimentalJujutsu: false }))).toBe(false)
    expect(jjWritesEnabled(() => ({}))).toBe(false)
    expect(jjWritesEnabled(() => null)).toBe(false)
    expect(jjWritesEnabled(undefined)).toBe(false)
    expect(
      jjWritesEnabled(() => {
        throw new Error('settings unreadable')
      })
    ).toBe(false)
  })

  it('refuses a remote Refresh without touching the workspace while the host setting is off', async () => {
    const resolved: string[] = []
    const commands = (settings: { experimentalJujutsu?: boolean } | null) =>
      new RuntimeJjCommands({
        getRuntimeSettings: () => ({}),
        getJjSettings: () => settings,
        resolveRuntimeGitTarget: async (selector) => {
          resolved.push(selector)
          throw new Error('workspace lookup reached')
        }
      })

    await expect(commands({}).refreshRuntimeJjWorkspace('id:wt')).resolves.toEqual({
      kind: 'writes-disabled'
    })
    await expect(commands(null).refreshRuntimeJjWorkspace('id:wt')).resolves.toEqual({
      kind: 'writes-disabled'
    })
    expect(resolved).toEqual([])

    // With the setting on, the request goes on to the workspace as usual.
    await expect(
      commands({ experimentalJujutsu: true }).refreshRuntimeJjWorkspace('id:wt')
    ).rejects.toThrow('workspace lookup reached')
    expect(resolved).toEqual(['id:wt'])
  })
})
