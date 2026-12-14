import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentTransition } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { SortStampsProducer } from './sort-stamps-producer'

const NOW = 1_800_000_000_000

describe('host unread flag with "unread only when an agent needs input"', () => {
  let dir = ''
  let store: ReturnType<typeof createStore>
  let folderId = ''
  let worktreeId = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-unread-needs-input-'))
    testState.dir = dir
    store = createStore()
    const project = store.createProjectGroup({
      name: 'Agents',
      parentPath: dir,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual'
    })
    folderId = store.createFolderWorkspace({ projectGroupId: project.id, folderPath: dir }).id
    worktreeId = folderWorkspaceKey(folderId)
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  })

  function producerWith(unreadOnlyWhenNeedsInput: boolean): (change: AgentPaneChange) => void {
    let emit: (change: AgentPaneChange) => void = () => {}
    const producer = new SortStampsProducer({
      store: () => store,
      isWriteFenced: () => false,
      onClientEvent: () => () => {},
      isViewing: () => false,
      unreadOnlyWhenNeedsInput: () => unreadOnlyWhenNeedsInput,
      onStampsWritten: () => {},
      now: () => NOW
    })
    producer.attachAgentTransitions({
      subscribeHostLists: (listener: (change: AgentPaneChange) => void) => {
        emit = listener
        return () => {}
      }
    })
    return emit
  }

  function move(transition: AgentTransition, to: 'done' | 'needs-you'): AgentPaneChange {
    return {
      kind: 'moved',
      paneKey: 'tab-1:leaf-1',
      workspace: { worktreeId, sshHostId: null },
      from: 'working',
      to,
      at: NOW,
      transition
    }
  }

  const isUnread = (): boolean => store.getFolderWorkspace(folderId)?.isUnread === true

  it.each([
    ['turn-finished', 'done'],
    ['errored', 'done']
  ] as const)('leaves the workspace read after %s when the setting is on', (transition, to) => {
    producerWith(true)(move(transition, to))
    expect(isUnread()).toBe(false)
  })

  it('raises unread when the agent needs input and the setting is on', () => {
    producerWith(true)(move('needs-input', 'needs-you'))
    expect(isUnread()).toBe(true)
  })

  it('raises unread after turn-finished when the setting is off', () => {
    producerWith(false)(move('turn-finished', 'done'))
    expect(isUnread()).toBe(true)
  })

  it('leaves the workspace read after a bell when the setting is on', () => {
    const producer = new SortStampsProducer({
      store: () => store,
      isWriteFenced: () => false,
      onClientEvent: () => () => {},
      isViewing: () => false,
      unreadOnlyWhenNeedsInput: () => true,
      onStampsWritten: () => {},
      now: () => NOW
    })
    producer.noteWorkspaceNews(worktreeId)
    expect(isUnread()).toBe(false)
  })
})
