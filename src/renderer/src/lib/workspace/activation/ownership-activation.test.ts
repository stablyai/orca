import { expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'

const departed = makeWorktree({ id: 'repo::/departed', repoId: 'repo', hostId: 'local' })
const fallback = makeWorktree({ id: 'repo::/fallback', repoId: 'repo', hostId: 'local' })
const chosen = makeWorktree({ id: 'repo::/chosen', repoId: 'repo', hostId: 'local' })

it.each([
  ['main', 'open', chosen.id],
  ['project', 'open', chosen.id],
  ['main', 'cancel', fallback.id],
  ['project', 'missing', fallback.id],
  ['tab', 'open', fallback.id]
] as const)(
  'reconciles a cold %s fallback after a newer digit (%s)',
  async (kind, intent, expected) => {
    vi.resetModules()
    const { useAppStore } = await import('@/store')
    const { setWindowOwnershipSnapshot } = await import('../ownership/window-ownership-client')
    const { installWindowOwnershipSelectionSync } =
      await import('@/runtime/window-ownership/window-ownership-selection-sync')
    const { installSetWindowSelectionSync } =
      await import('@/runtime/window-ownership/set-window-selection-sync')
    const { setVisibleWorktreeShortcutTargets } =
      await import('@/components/sidebar/worktree-list/listing/visible-worktrees')
    const { jumpToWorktreeIndexFromShortcut } =
      await import('@/hooks/app-commands/workspace-shortcut-ipc-bridge')
    const { loadWorktreeActivation } = await import('./lazy-worktree-activation')
    const unsubs: (() => void)[] = []
    vi.stubGlobal('window', { api: { ownership: { windowKind: kind, windowKey: kind } } })
    try {
      useAppStore.setState({
        workspaceSessionReady: true,
        activeView: 'terminal',
        activeWorktreeId: departed.id,
        activeWorkspaceExecutionHostId: 'local',
        worktreesByRepo: { repo: [departed, fallback, chosen] }
      })
      setWindowOwnershipSnapshot(
        {
          claims:
            kind === 'tab'
              ? [
                  {
                    windowKey: kind,
                    claims: [
                      {
                        kind: 'group',
                        groupId: 'group',
                        workspaceKey: fallback.id,
                        hostId: 'local'
                      }
                    ]
                  }
                ]
              : [],
          ownerByWorkspace: {
            [workspaceIdentityOf('local', departed.id)]: 'elsewhere',
            [workspaceIdentityOf('local', fallback.id)]: kind,
            [workspaceIdentityOf('local', chosen.id)]: kind
          }
        },
        { hydrated: true }
      )
      if (kind === 'project') {
        installSetWindowSelectionSync(unsubs)
      } else {
        installWindowOwnershipSelectionSync(unsubs)
      }
      expect(useAppStore.getState().activeWorktreeId).toBe(departed.id)
      setVisibleWorktreeShortcutTargets([{ id: chosen.id, executionHostId: 'local' }])
      const command = new AbortController()
      jumpToWorktreeIndexFromShortcut(0, command.signal)
      if (intent === 'cancel') {
        command.abort()
      } else if (intent === 'missing') {
        useAppStore.setState({ worktreesByRepo: { repo: [departed, fallback] } })
      }
      await loadWorktreeActivation()
      await Promise.resolve()
      expect(useAppStore.getState().activeWorktreeId).toBe(expected)
      expect(useAppStore.getState().worktreeNavHistory).toEqual([`local|${expected}`])
    } finally {
      unsubs.forEach((stop) => stop())
      setVisibleWorktreeShortcutTargets(null)
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
      useAppStore.setState(useAppStore.getInitialState(), true)
      vi.unstubAllGlobals()
    }
  }
)
