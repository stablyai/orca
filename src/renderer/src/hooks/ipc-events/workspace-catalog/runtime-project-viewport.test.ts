import { describe, expect, it } from 'vitest'
import { registerRuntimeProjectViewport } from './runtime-project-viewport'
import {
  refreshRuntimeProjectWorktreesAndLineage,
  withRuntimeSidebarRepos
} from './runtime-project-refresh-scheduler'

describe('runtime sidebar discovery', () => {
  it('reads the mounted projects first, follows the changing viewport and finishes the host', async () => {
    const calls: string[] = []
    let visible = ['last']
    const release = registerRuntimeProjectViewport((host) =>
      host === 'runtime:host' ? visible : []
    )
    try {
      await refreshRuntimeProjectWorktreesAndLineage(
        'host',
        ['offscreen', 'next', 'last', 'last'].map((id) => ({ id })),
        async (id) => {
          calls.push(id)
          if (id === 'last') {
            visible = ['next']
          }
        },
        async () => {
          calls.push('lineage')
        }
      )
      expect(calls).toEqual(['last', 'next', 'offscreen', 'lineage'])
    } finally {
      release()
    }
  })

  it('restores deferred icons even when a workspace read fails', async () => {
    const calls: string[] = []
    await expect(
      withRuntimeSidebarRepos(
        'host',
        async (_host, defer) => {
          defer(async () => {
            calls.push('icons')
          })
          return [{ id: 'project' }]
        },
        async () => {
          calls.push('workspaces')
          throw new Error('scan failed')
        }
      )
    ).rejects.toThrow('scan failed')
    expect(calls).toEqual(['workspaces', 'icons'])
  })
})
