import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import {
  readMigratedSavedUsageLimitCut,
  readSavedUsageLimitCut,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-account-switch'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { writeStructuredAgentSessionOrcaNote } from '../structured-agent-session-orca-note'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  beginAccountSwitch?: ReturnType<typeof beginAccountSwitch>
}
function beginAccountSwitch(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>
) {
  const { store, usageLimitAutoContinue: auto, logger, journalDatabase } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  return (running: () => boolean) => {
    const active = () => running() && auto?.isAccountSwitchingEnabled?.() === true
    if (!auto?.automaticSwitchAfter || !auto.switchAccountAfterLimit || !active()) {
      return
    }
    const after = {
      claude: auto.automaticSwitchAfter('claude'),
      codex: auto.automaticSwitchAfter('codex')
    }
    if (!Number.isFinite(after.claude) && !Number.isFinite(after.codex)) {
      return
    }
    const { switchAccountAfterLimit } = auto
    const cuts: Record<OrderedAccountProvider, AutomaticAccountSwitchCut[]> = {
      claude: [],
      codex: []
    }
    const isCurrent = ({ id, record, cut }: AutomaticAccountSwitchCut) =>
      active() &&
      store.getRecord(id) === record &&
      isUsageLimitChatOpen(store, id) &&
      !cancelsCut(record.usageLimitContinueCancel, cut) &&
      !auto.isWorkspaceAsleep(record.location.workspaceId, record.location.executionHostId)
    return {
      collect: (id: string, cut: HostUsageLimitCut) => {
        const { turnEndedAt } = cut
        const record = store.getRecord(id)
        if (
          cut.chain !== 0 ||
          turnEndedAt === undefined ||
          cut.fence === undefined ||
          !record ||
          (record.provider !== 'claude' && record.provider !== 'codex') ||
          record.location.executionHostId !== store.hostId ||
          record.location.wslDistro !== null ||
          turnEndedAt <= after[record.provider]
        ) {
          return
        }
        const { home } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
        if (home) {
          cuts[record.provider].push({ id, record, cut: { ...cut, turnEndedAt }, home })
        }
      },
      apply: async () => {
        for (const provider of ['claude', 'codex'] as const) {
          if (!cuts[provider].length || !active()) {
            continue
          }
          const moved = await switchAccountAfterLimit({
            provider,
            cuts: cuts[provider],
            isCurrent,
            commitAtCut: (trigger, run) =>
              context.serialize(trigger.id, async () => {
                const read = await (context.sessions.has(trigger.id)
                  ? readLoadedCut(trigger.id)
                  : readSavedUsageLimitCut(journalDatabase, trigger.id))
                return read?.turnItemId === trigger.cut.turnItemId &&
                  read.fence === trigger.cut.fence &&
                  isCurrent(trigger)
                  ? run()
                  : undefined
              })
          }).catch(warn)
          if (moved && active() && isUsageLimitChatOpen(store, moved.id)) {
            const { id, cut } = moved
            const agent = provider === 'claude' ? 'Claude' : 'Codex'
            await writeStructuredAgentSessionOrcaNote(
              host,
              id,
              `automatic-switch:${cut.turnItemId}`,
              {
                kind: 'status',
                text: `Switched this host to the next ${agent} account automatically.`,
                tone: 'notice',
                presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
              }
            ).catch(warn)
          }
        }
      }
    }
  }
}

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'send' | 'deps' | 'conversation'>,
  delivery: Pick<StructuredAgentSessionClientDelivery, 'publishStatus' | 'readUsageLimitCut'>
): StructuredAgentSessionUsageLimitContinue {
  const limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: delivery.readUsageLimitCut,
    readSavedCut: (id) => readSavedUsageLimitCut(context.deps.journalDatabase, id),
    readMigratedSavedCut: (id, options) =>
      readMigratedSavedUsageLimitCut(context.deps.journalDatabase, id, options),
    serialize: context.serialize,
    agentHasOpenWork: async (id, fence) => {
      if (context.sessions.get(id)?.child?.fence !== fence) {
        return false
      }
      const work = retainedStructuredAgentSessionWork(context, id)
      return structuredAgentSessionChildHasOpenWork(work, await work.currentWork())
    },
    send: (params) => host.send({ callerKey: 'trusted-local:usage-limit-continue' }, params),
    publish: delivery.publishStatus,
    beginAccountSwitch: beginAccountSwitch(context, host, delivery.readUsageLimitCut),
    now: context.now
  })
  limit.start()
  return limit
}

/** A reopened chat re-reads its cut from the loaded journal. */
export function opened(
  limit: Pick<StructuredAgentSessionUsageLimitContinue, 'forget'> | undefined,
  queued: { onOpened: (id: string) => void },
  id: string
): void {
  limit?.forget(id)
  queued.onOpened(id)
}

/** What the status feed says of a cut: a republish of a chat that isn't open (a bot's replaced Home
 *  Chat, loaded again to move its queue) carries no usage-limit stop; reopened, it says its state. */
export function published(
  host: Pick<StructuredAgentSessionHost, 'deps'> & {
    usageLimitContinue?: Pick<StructuredAgentSessionUsageLimitContinue, 'readState'>
  },
  id: string,
  cut: HostUsageLimitCut | null
): AgentSessionStatusSummary['usageLimitContinue'] {
  return cut && isUsageLimitChatOpen(host.deps.store, id)
    ? host.usageLimitContinue?.readState(id, cut)
    : undefined
}
