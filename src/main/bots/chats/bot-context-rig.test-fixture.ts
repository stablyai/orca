// A bot chat over the real host, launch instructions and turn context, with a scripted provider.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from '../turns/bot-turn-context'

const HOME_ID = 'pip-home'

const sentText = (message: AgentJournalMessageItem): string =>
  message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

export async function createBotContextRig(options: { soul: string; memory: string }) {
  const bot = {
    choices: BOT_WORK_CHOICE_DEFAULTS,
    id: 'bot-pip',
    name: 'Pip',
    agent: 'claude' as const,
    folderWorkspaceId: HOME_ID,
    chatSessionId: SESSION
  }
  const location = {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(HOME_ID),
    workspaceKind: 'folder' as const
  }
  const makeContext = () =>
    createBotTurnContext(
      localBotHomeFilesystem,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => bot
    )
  let context = makeContext()
  let home = ''
  let bound: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  const write = (name: string, text: string): void => {
    mkdirSync(join(home, name, '..'), { recursive: true })
    writeFileSync(join(home, name), text)
  }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    linksOnOpen: true,
    location,
    attach: { providerHandle: undefined },
    beforeAttach: (_host, root) => {
      home = join(root, 'pip-home')
      write('SOUL.md', options.soul)
      write('MEMORY.md', options.memory)
    },
    hostDeps: {
      turnContext: {
        plan: (...args) => context.plan(...args),
        launchUpdate: (...args) => context.launchUpdate!(...args),
        launchedInstructions: (id) => context.launchedInstructions!(id),
        compacted: (...args) => context.compacted!(...args),
        providerDisconnected: (id) => context.providerDisconnected!(id),
        unrun: (...args) => context.unrun!(...args),
        compactionGeneration: (id) => context.compactionGeneration!(id)
      }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        const record = bound?.store.getRecord(SESSION)
        await botSessionInstructions(
          context,
          [bot],
          {
            ...(record ?? {
              sessionId: SESSION,
              provider: 'claude' as const,
              location,
              providerHandleChain: []
            }),
            instructionsEachStart: false
          },
          home
        )
        return scripted.acquire(input)
      }
    })
  })
  bound = rig

  const settle = (id: string, how: 'ran' | 'withdrawn' | 'unknown'): Promise<void> =>
    how === 'ran'
      ? rig.settleAccepted(id, id)
      : how === 'unknown'
        ? rig.host.mutations.settleLateDispatch({
            sessionId: SESSION,
            clientMessageId: id,
            state: 'unknown',
            reason: 'provider idle'
          })
        : rig.host.mutations.settleLateDispatch({
            sessionId: SESSION,
            clientMessageId: id,
            state: 'rejected',
            unrun: true,
            ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), {
              surface: 'rejection'
            })
          })
  /** One message, admitted on write and then settled; what the agent was handed. */
  const send = async (
    how: 'ran' | 'withdrawn' | 'unknown' = 'ran',
    sendOptions?: RigSendOptions
  ): Promise<string> => {
    const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
    const id = await rig.workingSend({ ...sendOptions, fence })
    await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
    await settle(id, how)
    const { body } = rig.dispatch.mock.calls
      .map(([sent]) => sent)
      .findLast((sent) => sent.clientMessageId === id)!
    return sentText(body)
  }
  return {
    rig,
    bot,
    write,
    send,
    context: () => context,
    keys: () => rig.store.getRecord(SESSION)?.botContextKeys,
    restart: async () => {
      await rig.crashRestartHostFromDisk()
      context = makeContext()
    }
  }
}
