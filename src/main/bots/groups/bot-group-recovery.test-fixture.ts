import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { onTestFinished } from 'vitest'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readBotLaunchTargets } from '../../runtime/orchestration/db/reader-worker/bot-launch-targets'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { runtimeBotGroups } from './bot-group-runtime'

export const busy = (): never => {
  throw new Error('SQLITE_BUSY')
}

export function room(id = 'release'): BotGroup {
  return {
    id,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: 'release',
    folderWorkspaceId: `home-${id}`,
    createdAt: 0,
    replyMode: { kind: 'all' },
    members: [{ botId: 'scout', sessionId: `bot-group-member-${id}` }]
  }
}

export function setup({
  parts,
  bots,
  ...ports
}: { parts?: object; bots?: object; [port: string]: unknown } = {}) {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: {
          departures: NO_MOVING_BOTS,
          enabled: () => true,
          list: () => [{ id: 'scout', name: 'Scout' }]
        },
        ...bots
      },
      orchestration: {
        orchestrationDatabase: {
          botLaunchTargets: async (args: Parameters<typeof readBotLaunchTargets>[1]) =>
            readBotLaunchTargets(db, args)
        },
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } },
      ...parts
    },
    ...ports
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tests supply only the room lifecycle and notification ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  function append(group: BotGroup, operationId = group.id) {
    const {
      id,
      members: [member]
    } = group
    store.put(group)
    return store.append(
      {
        id,
        groupId: id,
        author: { kind: 'owner' },
        text: 'Check',
        createdAt: 1,
        turns: [{ ...member, botName: 'Scout', agent: 'claude', avatar: null, operationId }]
      },
      new Map([[operationId, 'context']])
    )
  }
  return { db, groups, store, append }
}
