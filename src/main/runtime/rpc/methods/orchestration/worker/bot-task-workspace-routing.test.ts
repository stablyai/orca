import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema } from '../../../../../../shared/bots/bot-record-schemas'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import {
  botTaskReference,
  repoMatchesBotTaskProject,
  selectBotTaskReference
} from '../../../../../bots/bot-task-workspace-reference'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { resolveWorkerWorktreeCreationTarget } from './start/placement/worker-worktree-creation'
import type { WorkerStartInput } from './start/worker-start-input'
import { dispatchBotTaskWorkspace, previewBotTaskWorkspace } from './bot-task-workspace-routing'
import type { WorkerStartMutation } from './start/worker-start-mutation'
import { OrchestrationMutationExecutor } from '../../../orchestration/mutations/orchestration-mutation-executor'

const writer = vi.hoisted(() => ({ bot: { id: 'bot-1', routeWorkersByTaskWorkspace: true } }))
vi.mock('../../bots-items-caller', () => ({ itemsWriter: () => writer }))

const ISSUE = 'https://github.com/owner/delivery/issues/7'
const folder: FolderWorkspace = {
  id: 'story',
  projectGroupId: 'engineering',
  name: 'Delivery story',
  folderPath: '/projects/docs',
  linkedTask: {
    provider: 'github',
    type: 'issue',
    number: 7,
    url: ISSUE,
    title: 'Delivery story',
    repoId: 'docs'
  },
  linkedTaskSourceContext: {
    kind: 'task-source',
    provider: 'github',
    projectId: 'github:owner/docs',
    hostId: 'local',
    repoId: 'docs',
    providerIdentity: { provider: 'github', owner: 'owner', repo: 'docs' }
  },
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 1,
  lastActivityAt: 1
}
const group: ProjectGroup = {
  id: 'engineering',
  name: 'Engineering',
  parentPath: '/projects',
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}
function repo(id: string): Repo {
  return {
    id,
    path: `/projects/${id}`,
    displayName: id,
    badgeColor: '',
    kind: 'git',
    addedAt: 1,
    projectGroupId: group.id,
    upstream: { owner: 'owner', repo: id }
  }
}

type Child = Worktree & { workspaceLineage: WorkspaceLineage }
type RoutingContext = Parameters<typeof previewBotTaskWorkspace>[1]
function child(name: string, repoId = 'delivery', parentId = 'story'): Child {
  const id = `${repoId}::/worktrees/${name}`
  return {
    ...folderWorkspaceToWorktree({ ...folder, linkedTask: null }),
    id,
    repoId,
    path: `/worktrees/${name}`,
    branch: `refs/heads/${name}`,
    displayName: name,
    instanceId: name,
    workspaceLineage: {
      childWorkspaceKey: `worktree:${id}`,
      childInstanceId: name,
      parentWorkspaceKey: `folder:${parentId}`,
      parentInstanceId: parentId,
      origin: 'cli',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    }
  }
}

let close: (() => void) | undefined
afterEach(() => {
  close?.()
  close = undefined
  writer.bot.routeWorkersByTaskWorkspace = true
})

function fixture(folders = [folder], children: Child[] = []) {
  const db = new OrchestrationDb(':memory:')
  const items = BotItemsStore.open(':memory:')
  close = () => {
    items.dispose()
    db.close()
  }
  const repos = [repo('docs'), repo('delivery')]
  const item = items.add(
    {
      ownerBotId: 'bot-1',
      chatId: 'home',
      title: 'Ship the story',
      status: 'planned',
      source: { kind: 'home', title: null },
      links: [{ kind: 'url', ref: ISSUE }]
    },
    { kind: 'bot', botId: 'bot-1', chatId: 'home' }
  )
  const row = (selector: string) => {
    const id = selector.replace(/^id:/, '')
    const match = children.find((entry) => entry.id === id || selector === `path:${entry.path}`)
    if (!match) {
      throw new Error('selector_not_found')
    }
    return match
  }
  const context = (sessionId: string): RoutingContext => {
    const supplied = {
      orchestrationCaller: { sessionId },
      runtime: {
        getOrchestrationDb: () => db,
        getTerminalPaneKey: () => null,
        botItems: {
          store: () => ({
            byNumber: async (n: number) => items.byNumber(n),
            get: async (uid: string) => items.get(uid),
            links: async (uid: string) => items.links(uid)
          })
        },
        listVisibleProjectGroups: () => [group],
        listVisibleFolderWorkspaces: () => folders,
        listVisibleRepos: () => repos,
        showRepo: async (selector: string) => repos.find((entry) => `id:${entry.id}` === selector),
        listWorkspaceLineage: async () =>
          Object.fromEntries(
            children.map((entry) => [
              entry.workspaceLineage.childWorkspaceKey,
              entry.workspaceLineage
            ])
          ),
        findWorkspaceReferences: async () => ({ matches: [] }),
        showManagedWorktree: async (selector: string) => row(selector),
        showManagedTerminalWorkspace: async (selector: string) => {
          const selected = folders.find((entry) => selector === `folder:${entry.id}`)
          return selected ? folderWorkspaceToWorktree(selected) : row(selector)
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture implements the catalog and DB reads used by the resolver.
    return supplied as unknown as RoutingContext
  }
  const start = vi.fn(async (input: WorkerStartInput, mutationReceipt?: WorkerStartMutation) => {
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskId: db.createTask({ runId: 'run_legacy_local', spec: 'Delivery brief' }).id,
      startOptions: { taskWorkspaceDelivery: input.taskWorkspaceDelivery },
      mutationReceipt,
      originRef: input.origin
    })
    const workspace = input.taskWorkspaceDelivery?.placement.workspace
    const createdId =
      workspace?.kind === 'new-child' ? `${workspace.repoId}::/worktrees/created` : undefined
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'worktree_created',
      worktreeId: createdId ?? input.worktree,
      ...(createdId
        ? { effects: [{ kind: 'worktree', id: createdId, name: 'Created child' }] }
        : {})
    })
    db.markWorkerDispatchReady(dispatch.id)
    return { dispatchId: dispatch.id, state: 'ready' }
  })
  return { context, start, item }
}

const request = (
  scope: 'folder' | 'repo'
): WorkerStartInput & Pick<Parameters<typeof previewBotTaskWorkspace>[0], 'taskWorkspace'> => ({
  from: 'home',
  origin: 'bot-item:1',
  spec: 'Delivery brief',
  taskWorkspace: { scope, delivery: 'implementation' }
})

describe('bot task-workspace routing', () => {
  it('accepts an explicitly linked PR and recognizes the canonical GitHub SSH alias', () => {
    const review = 'https://github.com/owner/delivery/pull/25'
    const links = [
      { kind: 'url', ref: ISSUE },
      { kind: 'pr', ref: review }
    ]
    expect(selectBotTaskReference(undefined, links)?.url).toBe(ISSUE)
    expect(selectBotTaskReference(review, links)?.url).toBe(review)
    expect(
      repoMatchesBotTaskProject(
        {
          ...repo('delivery'),
          upstream: null,
          gitRemoteIdentity: {
            canonicalKey: 'ssh.github.com/owner/delivery',
            remoteName: 'origin',
            remoteUrl: 'ssh://git@ssh.github.com:443/owner/delivery.git'
          }
        },
        botTaskReference(ISSUE).project!
      )
    ).toBe(true)
  })

  it('leaves old bot records off and delegates legacy worker placement without routing', async () => {
    expect(BotSchema.parse(makeTestBot()).routeWorkersByTaskWorkspace).toBeUndefined()
    const { context } = fixture()
    writer.bot.routeWorkersByTaskWorkspace = false
    const original = {
      from: 'home',
      spec: 'Unrelated work',
      origin: 'bot-item:1',
      worktree: 'new-child'
    }
    const legacy = vi.fn(async () => 'legacy')
    await expect(dispatchBotTaskWorkspace(original, context('home'), legacy)).resolves.toBe(
      'legacy'
    )
    expect(legacy.mock.calls).toHaveLength(1)
    await expect(previewBotTaskWorkspace(request('repo'), context('home'))).rejects.toThrow(
      /enable route workers/i
    )
  })

  it('previews Folder scope and selects the canonical task repo despite the Folder’s project hint', async () => {
    const { context, start } = fixture()
    const home = context('home')
    await expect(previewBotTaskWorkspace(request('folder'), home)).resolves.toMatchObject({
      action: 'start',
      group: { id: 'engineering', hostId: 'local' },
      folder: { selector: 'folder:story' },
      workspace: { kind: 'folder', selector: 'folder:story' }
    })
    const repoScope = request('repo')
    await expect(previewBotTaskWorkspace(repoScope, home)).resolves.toMatchObject({
      action: 'start',
      workspace: { kind: 'new-child', repoId: 'delivery', parent: 'folder:story' }
    })
    await expect(previewBotTaskWorkspace({ ...repoScope, repo: 'id:docs' }, home)).rejects.toThrow(
      /does not match the repository/
    )
    await expect(
      dispatchBotTaskWorkspace(repoScope, home, async (input) => {
        const target = await resolveWorkerWorktreeCreationTarget({
          runtime: home.runtime,
          requestedWorktree: input.worktree!,
          callerWorktreeId: 'folder:bot-home',
          repo: input.repo,
          taskParentFolder: input.taskParentFolder
        })
        expect(target).toEqual({
          repoSelector: 'id:delivery',
          parentFolderWorkspace: 'folder:story'
        })
        expect(input.taskWorkspaceReference?.url).toBe(ISSUE)
        return start(input)
      })
    ).resolves.toMatchObject({ state: 'ready' })
    await expect(previewBotTaskWorkspace(repoScope, home)).resolves.toMatchObject({
      action: 'continue',
      workspace: {
        kind: 'worktree',
        selector: 'id:delivery::/worktrees/created',
        name: 'Created child'
      }
    })
  })

  it('reuses the live repo child and rejects a worktree with unrelated lineage', async () => {
    const { context, start } = fixture(
      [folder],
      [child('right'), child('wrong', 'delivery', 'elsewhere')]
    )
    await expect(
      previewBotTaskWorkspace(request('repo'), context('automation'))
    ).resolves.toMatchObject({
      workspace: { kind: 'worktree', selector: 'id:delivery::/worktrees/right' }
    })
    await expect(
      previewBotTaskWorkspace(
        { ...request('repo'), worktree: 'id:delivery::/worktrees/wrong' },
        context('home')
      )
    ).rejects.toThrow(/must be a live child/)
    await dispatchBotTaskWorkspace(request('repo'), context('home'), start)
    await expect(
      previewBotTaskWorkspace(
        { ...request('repo'), worktree: 'path:/worktrees/right' },
        context('automation')
      )
    ).resolves.toMatchObject({
      action: 'continue',
      workspace: { selector: 'id:delivery::/worktrees/right' }
    })
  })

  it('refuses competing Folder candidates and reports a missing Folder with its Group', async () => {
    const folders = [folder, { ...folder, id: 'other' }]
    const { context } = fixture(folders)
    await expect(previewBotTaskWorkspace(request('repo'), context('home'))).rejects.toThrow(
      /folder:story.*folder:other/
    )
    folders.splice(0)
    await expect(previewBotTaskWorkspace(request('repo'), context('home'))).rejects.toThrow(
      /No task Folder.*Engineering.*reference add/
    )
  })

  it('records a single delivery for concurrent Home Chat and automation requests and permits distinct work', async () => {
    const folders = [folder]
    const { context, start } = fixture(folders)
    const params = request('folder')
    const home = context('home')
    const automation = context('automation')
    const trigger = {
      ...params,
      origin: undefined,
      taskWorkspace: { ...params.taskWorkspace, reference: ISSUE }
    }
    const method = 'orchestration.workerStart'
    const executor = new OrchestrationMutationExecutor(home.runtime)
    const run = (id: string, input: WorkerStartInput, ctx: typeof home, receiver = executor) =>
      receiver.run(
        { id, method, authToken: 'test', orchestrationRequestId: id },
        input,
        (mutation) =>
          dispatchBotTaskWorkspace(
            input,
            {
              ...ctx,
              orchestrationMutation: mutation?.identity,
              recordMutationReceipt: mutation?.recordReceipt
            },
            (selected) => start(selected, mutation?.identity)
          )
      )
    const results = await Promise.all([
      run('home', params, home),
      run('automation', trigger, automation)
    ])
    expect(start).toHaveBeenCalledTimes(1)
    const [{ dispatchId }] = await Promise.all(start.mock.results.map((result) => result.value))
    expect(results).toContainEqual(
      expect.objectContaining({
        taskWorkspacePlan: expect.objectContaining({
          action: 'continue',
          dispatchId,
          state: 'ready'
        })
      })
    )
    await expect(
      run('automation', trigger, automation, new OrchestrationMutationExecutor(home.runtime))
    ).resolves.toMatchObject({ dispatchId })
    expect(start).toHaveBeenCalledTimes(1)
    await expect(previewBotTaskWorkspace(params, automation)).resolves.toMatchObject({
      action: 'continue',
      dispatchId,
      workspace: { selector: 'folder:story' }
    })
    await dispatchBotTaskWorkspace(
      { ...trigger, taskWorkspace: { ...trigger.taskWorkspace, delivery: 'review' } },
      automation,
      start
    )
    expect(start).toHaveBeenCalledTimes(2)

    folders[0] = { ...folder, isArchived: true }
    writer.bot.routeWorkersByTaskWorkspace = false
    await expect(run('recovery', params, home)).resolves.toMatchObject({ dispatchId })
    await expect(
      previewBotTaskWorkspace(
        {
          ...params,
          taskWorkspace: { ...params.taskWorkspace, folder: 'folder:another' }
        },
        home
      )
    ).rejects.toThrow(/already belongs to task Folder folder:story/)
    expect(start).toHaveBeenCalledTimes(2)
  })
})
