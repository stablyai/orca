import { describe, expect, it } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { publicRuntimeEnvironment } from '../../rpc/testing/paired-runtime-environment-test-fixture'
import { restoredEditorReowns } from './server-layout-restored-editors'
import { createServerEditorHandover } from './server-layout-editor-handover'
import { routingInputs, sameValues } from './server-layout-frame-routing-inputs'

const ENV = 'env-1'
const WT = 'repo-1::/work/repo'
const PATH = '/work/repo/a.ts'

function file(id: string, patch: Partial<OpenFile> = {}): OpenFile {
  return {
    id,
    filePath: PATH,
    relativePath: 'a.ts',
    worktreeId: WT,
    language: 'typescript',
    isDirty: true,
    mode: 'edit',
    ...patch
  }
}

/** A file opened on an SSH host's relay route, before that host became a server. */
function openedOverSsh(id: string, targetId: string): OpenFile {
  const provenance: EditorFileOperationProvenance = {
    generation: {
      route: { executionHostId: `ssh:${targetId}`, runtimeEnvironmentId: null },
      runtimeConnectionGeneration: null,
      runtimePairingRevision: undefined,
      runtimeSshGeneration: null,
      nestedSshGeneration: null,
      directSshGeneration: 1
    },
    ownershipProjection: 'explicit'
  }
  return file(id, { operationProvenance: provenance })
}

/** The server converted from SSH host `ssh-1`, holding WT; `serverWorktree: false` before its list arrives. */
function serverStore(openFiles: OpenFile[], serverWorktree = true) {
  const store = createTestStore()
  store.setState({
    runtimeEnvironments: [
      publicRuntimeEnvironment({
        id: ENV,
        orcadDeployment: {
          kind: 'ssh',
          sshTargetId: 'ssh-1',
          sshTargetGeneration: 1,
          localPort: 6768,
          remotePort: 6768
        }
      })
    ],
    repos: [
      {
        id: 'repo-1',
        path: '/work/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        connectionId: ENV,
        executionHostId: `runtime:${ENV}`
      }
    ],
    worktreesByRepo: serverWorktree
      ? {
          'repo-1': [
            makeWorktree({
              id: WT,
              repoId: 'repo-1',
              path: '/work/repo',
              hostId: `runtime:${ENV}`,
              runtimeOwnerEnvironmentId: ENV
            })
          ]
        }
      : {},
    openFiles
  })
  return store
}

describe('restored editors a server gate re-owns first', () => {
  it('takes unowned files and files opened over the converted SSH host, not other owners', () => {
    const store = serverStore([
      file('restored'),
      openedOverSsh('relay-era', 'ssh-1'),
      openedOverSsh('other-host', 'ssh-2'),
      file('server-owned', { runtimeEnvironmentId: ENV })
    ])

    const reowns = restoredEditorReowns(store.getState(), WT, ENV)

    expect(reowns.map(({ file }) => file.id)).toEqual(['restored', 'relay-era'])
    expect(reowns.every(({ route }) => route?.worktreeId === WT)).toBe(true)
  })

  it('holds the gate while a restored file has no route, and frees it when the file closes', () => {
    const store = serverStore([file('restored')], false)
    const handover = createServerEditorHandover({
      environmentId: ENV,
      getState: () => store.getState(),
      serverLayout: () => undefined,
      supportsAgentReply: () => false,
      onAnswered: () => {}
    })

    expect(restoredEditorReowns(store.getState(), WT, ENV)).toEqual([
      { file: store.getState().openFiles[0], route: null }
    ])
    expect(handover.admits(WT)).toBe(false)
    expect(handover.waitsOnFiles()).toBe(true)

    store.setState({ openFiles: [] })

    expect(handover.admits(WT)).toBe(true)
    expect(handover.waitsOnFiles()).toBe(false)
  })

  it('admits an older server without sending a reply opened before the route was ready', () => {
    const id = 'agent-reply::before-handover'
    const store = serverStore([file(id, { filePath: id, mode: 'agent-reply', isDirty: false })])
    store.setState({
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({
            id,
            worktreeId: WT,
            groupId: 'group',
            contentType: 'editor',
            label: 'Agent reply'
          })
        ]
      },
      groupsByWorktree: {
        [WT]: [makeTabGroup({ id: 'group', worktreeId: WT, activeTabId: id, tabOrder: [id] })]
      }
    })
    const handover = createServerEditorHandover({
      environmentId: ENV,
      getState: store.getState,
      serverLayout: () => undefined,
      supportsAgentReply: () => false,
      onAnswered: () => {}
    })

    expect(handover.admits(WT)).toBe(true)
    expect(handover.hasPending()).toBe(false)
    handover.close()
  })

  it('asks again when a folder workspace arrives, since its files route through it', () => {
    const store = serverStore([])
    const statuses = new Map()
    const before = routingInputs(store.getState(), statuses)
    store.setState({ folderWorkspaces: [] })

    expect(sameValues(before, routingInputs(store.getState(), statuses))).toBe(false)
  })
})
