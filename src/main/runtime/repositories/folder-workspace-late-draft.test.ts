import { afterEach, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AgentSessionTabTable } from '../agent-session/records/agent-session-tab-table'
import { teardownFolderWorkspacePtys } from '../workspaces/removal/folder-workspace-pty-teardown'
import { deleteFolderWorkspaceRow } from './folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only operations used by this isolated folder sweep are supplied.
  return value as T
}

afterEach(() => setStructuredAgentSessionHost(null))

it.each(['success', 'metadata failure', 'notification failure'])(
  'keeps detached chats on late draft refusal and waits for retirement on retry (%s)',
  async (retry) => {
    const workspaceId = 'folder:orchard'
    const rows = [{ id: 'orchard', folderPath: '/orchard' }]
    const files: { dirtyDraftContent: string }[] = []
    const tabs = new AgentSessionTabTable()
    const layout = new Set(['ideas', 'plan', 'remote'])
    const events: string[] = []
    for (const id of layout) {
      tabs.show(id)
    }
    setStructuredAgentSessionHost(
      stub({
        deps: {
          store: {
            listConversations: () =>
              tabs.sessionIds().map((sessionId) => ({
                sessionId,
                location: {
                  workspaceId,
                  executionHostId: sessionId === 'remote' ? 'ssh:other' : 'local'
                }
              })),
            getConversation: () => ({
              ownerObservation: { claimStatus: 'released', deathEvidence: true }
            }),
            hideSessionTabs: async (select: () => string[]) => {
              for (const id of select()) {
                tabs.hide(id)
              }
            }
          }
        },
        getSessionTabId: (id: string) => tabs.tabIdFor(id) ?? null,
        finishHiddenSessionTabs: () => {},
        notifySessionTabHidden: (id: string) => events.push(id)
      })
    )
    let editing = true
    const deps: RuntimeProjectGroupDependencies = {
      getStore: () =>
        stub({
          getFolderWorkspaces: () => rows,
          getWorkspaceSessionHostIds: () => ['local'],
          getWorkspaceSession: () => ({ openFilesByWorktree: { [workspaceId]: files } }),
          removeFolderWorkspace: () => Boolean(rows.pop())
        }),
      resolveRepo: async () => {
        throw new Error('Unexpected repository lookup')
      },
      resolveFolderConnectionId: () => null,
      acquireFileWatcherRemoval: async () => ({
        finish: async () => {
          events.push('released')
        }
      }),
      teardownFolderWorkspacePtys: (...target) =>
        teardownFolderWorkspacePtys(
          {
            getLocalProvider: () => stub({ listProcesses: async () => [] }),
            onPtyStopped: null,
            runtime: stub({
              stopTerminalsForWorktree: async () => {
                if (editing) {
                  files.push({ dirtyDraftContent: 'unsaved' })
                }
                return { stopped: 0 }
              },
              captureStructuredAgentSessionPresentation: (id: string) => ({
                raw: null,
                saved: [{ worktreeId: workspaceId, tabId: tabs.tabIdFor(id) }]
              }),
              currentLocalStructuredSessionPresentation: () => null,
              removeCapturedStructuredSessionSavedTabs: (id: string) => layout.delete(id)
            })
          },
          ...target
        ),
      cleanupRemovedFolderWorkspaceState: async () => {
        if (retry === 'metadata failure') {
          throw new Error(retry)
        }
      },
      notifyReposChanged: () => {},
      emitWorktreeLifecycle: (event) => {
        events.push(event.kind)
        if (retry === 'notification failure') {
          throw new Error(retry)
        }
      }
    }
    const remove = () => deleteFolderWorkspaceRow(deps, 'orchard', {})
    await expect(remove()).rejects.toThrow('Unsaved editor changes')
    expect(rows).toHaveLength(1)
    expect(files).toEqual([{ dirtyDraftContent: 'unsaved' }])
    expect(tabs.sessionIds()).toEqual(['ideas', 'plan', 'remote'])
    expect([...layout]).toEqual(['ideas', 'plan', 'remote'])
    expect(events).toEqual(['released'])

    editing = false
    files.length = 0
    const result = expect(remove())
    await (retry === 'success'
      ? result.resolves.toEqual({ deleted: true })
      : result.rejects.toThrow(retry))
    expect(rows).toHaveLength(0)
    expect(tabs.sessionIds()).toEqual(['remote'])
    expect([...layout]).toEqual(['remote'])
    expect(events).toEqual(['released', 'removed', 'ideas', 'plan', 'released'])
  }
)
