// Guards #69242 (STA-28505): switching a bot's agent updates following automations in one batched write, flush, and publish.
import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  updateAutomation,
  updateAutomations
} from '../../persistence/scheduling-automations/automation-definition-update'
import type { AutomationDefinitionOperations } from '../../persistence/scheduling-automations/automation-definition-operations'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../bot.test-fixture'

function makeAutomation(id: string, overrides: Partial<Automation> = {}): Automation {
  return {
    id,
    name: `Automation ${id}`,
    prompt: 'Check status',
    precheck: null,
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: folderWorkspaceKey('folder-scout'),
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 1_700_000_000_000,
    enabled: true,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 30,
    nextRunAt: 1_700_000_060_000,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function createRuntimeHarness(initialBots: Bot[], initialAutomations: Automation[]) {
  const bots = new Map(initialBots.map((bot) => [bot.id, bot]))
  let storeFlushes = 0
  let asyncFlushes = 0
  const publishedChanges: unknown[] = []
  let resolvePublish: (() => void) | null = null
  const firstPublish = new Promise<void>((resolve) => {
    resolvePublish = resolve
  })

  const ops: AutomationDefinitionOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal persisted state for automation update operations.
    state: {
      automations: [...initialAutomations],
      repos: [],
      projectHostSetups: [],
      sshConnections: []
    } as never,
    storageAuthority: 'desktop',
    flush: () => {
      storeFlushes += 1
    },
    recordCreated: () => {}
  }

  const store = {
    getBots: () => [...bots.values()],
    saveBot: (next: Bot) => {
      bots.set(next.id, next)
    },
    removeBot: (id: string) => {
      bots.delete(id)
    },
    getProjectGroups: () => [],
    createProjectGroup: () => ({ id: 'pg', name: 'Bots', hidden: true, createdAt: 0 }),
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => {},
    getRepos: () => [],
    getSettings: () => ({}),
    listAutomations: () => ops.state.automations,
    updateAutomation: (
      id: Parameters<typeof updateAutomation>[1],
      updates: Parameters<typeof updateAutomation>[2],
      options: Parameters<typeof updateAutomation>[3]
    ) => updateAutomation(ops, id, updates, options),
    updateAutomations: (batch: Parameters<typeof updateAutomations>[1]) =>
      updateAutomations(ops, batch),
    flushPendingOrThrowAsync: async () => {
      asyncFlushes += 1
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RuntimeStore subset for bot automation sync tests.
  const runtime = new OrcaRuntimeService(store as never)
  const notifier = {
    automationsChanged: (payload?: unknown) => {
      publishedChanges.push(payload)
      resolvePublish?.()
      resolvePublish = null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RuntimeNotifier subset for automation publish counting.
  runtime.setNotifier(notifier as never)

  return {
    runtime,
    ops,
    firstPublish,
    counts: () => ({
      storeFlushes,
      asyncFlushes,
      publishes: publishedChanges.length
    })
  }
}

describe('bot automation agent sync', () => {
  it('batches following-automation updates into one write, flush, and publish on bot agent switch', async () => {
    const scout = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      agent: 'claude',
      folderWorkspaceId: 'folder-scout'
    })
    const other = makeTestBot({
      id: 'bot-other',
      name: 'Other',
      agent: 'claude',
      folderWorkspaceId: 'folder-other'
    })

    const following = Array.from({ length: 6 }, (_, index) =>
      makeAutomation(`follow-${index + 1}`, {
        agentId: 'claude',
        bot: { botId: scout.id, runsIn: index % 2 === 0 ? 'chat' : 'new', resultsTo: 'chat' }
      })
    )
    const explicitSetup = makeAutomation('explicit-new', {
      agentId: 'claude',
      bot: {
        botId: scout.id,
        runsIn: 'new',
        resultsTo: 'chat',
        agentSetup: { agent: 'claude' }
      }
    })
    const otherBotAuto = makeAutomation('other-bot-auto', {
      agentId: 'claude',
      workspaceId: folderWorkspaceKey('folder-other'),
      bot: { botId: other.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    const projectAuto = makeAutomation('project-auto', {
      agentId: 'claude',
      projectId: 'repo-1',
      workspaceId: 'ws-1'
    })

    const harness = createRuntimeHarness(
      [scout, other],
      [...following, explicitSetup, otherBotAuto, projectAuto]
    )

    await harness.runtime.bots.update(scout.id, { agent: 'codex' })
    await harness.firstPublish
    await Promise.resolve()

    const updated = harness.ops.state.automations.filter((a) => a.id.startsWith('follow-'))
    expect(updated.every((a) => a.agentId === 'codex')).toBe(true)
    expect(harness.counts()).toEqual({
      storeFlushes: 1,
      asyncFlushes: 1,
      publishes: 1
    })

    const byId = new Map(harness.ops.state.automations.map((a) => [a.id, a]))
    expect(byId.get('explicit-new')?.agentId).toBe('claude')
    expect(byId.get('other-bot-auto')?.agentId).toBe('claude')
    expect(byId.get('project-auto')?.agentId).toBe('claude')
  })

  it('performs zero flushes and publishes when a bot has zero following automations', async () => {
    const scout = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      agent: 'claude',
      folderWorkspaceId: 'folder-scout'
    })
    const explicitOnly = makeAutomation('explicit-only', {
      agentId: 'claude',
      bot: {
        botId: scout.id,
        runsIn: 'new',
        resultsTo: 'chat',
        agentSetup: { agent: 'claude' }
      }
    })

    const harness = createRuntimeHarness([scout], [explicitOnly])

    await harness.runtime.bots.update(scout.id, { agent: 'codex' })
    await Promise.resolve()

    expect(harness.counts()).toEqual({
      storeFlushes: 0,
      asyncFlushes: 0,
      publishes: 0
    })
    expect(harness.ops.state.automations[0]?.agentId).toBe('claude')
  })

  it('isolates per-automation refusals in a batch without blocking valid following updates', async () => {
    const scout = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      agent: 'codex',
      folderWorkspaceId: 'folder-scout'
    })
    const following = makeAutomation('follow-ok', {
      agentId: 'claude',
      bot: { botId: scout.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    const explicitSetup = makeAutomation('explicit-refused', {
      agentId: 'claude',
      bot: {
        botId: scout.id,
        runsIn: 'new',
        resultsTo: 'chat',
        agentSetup: { agent: 'claude' }
      }
    })

    const harness = createRuntimeHarness([scout], [following, explicitSetup])

    const results = await harness.runtime.updateAutomations([
      { id: 'missing-auto', updates: { agentId: 'codex' } },
      { id: 'explicit-refused', updates: { agentId: 'codex' } },
      { id: 'follow-ok', updates: { agentId: 'codex' } }
    ])

    expect(results).toHaveLength(3)
    expect('error' in results[0]).toBe(true)
    expect('error' in results[1]).toBe(true)
    expect('automation' in results[2] && results[2].automation.agentId).toBe('codex')
    expect(harness.counts()).toEqual({
      storeFlushes: 1,
      asyncFlushes: 1,
      publishes: 1
    })
    const byId = new Map(harness.ops.state.automations.map((a) => [a.id, a]))
    expect(byId.get('follow-ok')?.agentId).toBe('codex')
    expect(byId.get('explicit-refused')?.agentId).toBe('claude')
  })
})
