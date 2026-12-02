import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import {
  readSavedUsageLimitCut,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-account-switch'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  beginAccountSwitch?: (active: () => boolean) =>
    | {
        collect: (id: string, cut: HostUsageLimitCut) => void
        apply: () => Promise<void>
      }
    | undefined
}

function beginAccountSwitch(
  context: StructuredAgentSessionMutationContext,
  readCut: (id: string) => Promise<HostUsageLimitCut | null>
): NonNullable<UsageLimitSweepDeps['beginAccountSwitch']> {
  const { store, usageLimitAutoContinue: auto, logger } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  return (active) => {
    if (!auto?.automaticSwitchAfter || !auto.switchAccountAfterLimit) {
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
      !auto.isWorkspaceAsleep(record.location.workspaceId)
    return {
      collect: (id, { turnEndedAt, ...cut }) => {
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
          await switchAccountAfterLimit({
            provider,
            cuts: cuts[provider],
            isCurrent,
            commitAtCut: (trigger, run) =>
              context.serialize(trigger.id, async () => {
                const read = await readCut(trigger.id)
                return read?.turnItemId === trigger.cut.turnItemId &&
                  read.fence === trigger.cut.fence &&
                  isCurrent(trigger)
                  ? run()
                  : undefined
              })
          }).catch(warn)
        }
      }
    }
  }
}

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'send'>,
  delivery: Pick<StructuredAgentSessionClientDelivery, 'publishStatus' | 'readUsageLimitCut'>
): StructuredAgentSessionUsageLimitContinue {
  const limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: delivery.readUsageLimitCut,
    readSavedCut: (id) => readSavedUsageLimitCut(context.deps.journalDatabase, id),
    serialize: context.serialize,
    send: (params) => host.send({ callerKey: 'trusted-local:usage-limit-continue' }, params),
    publish: delivery.publishStatus,
    beginAccountSwitch: beginAccountSwitch(context, (id) =>
      context.sessions.has(id)
        ? delivery.readUsageLimitCut(id)
        : readSavedUsageLimitCut(context.deps.journalDatabase, id)
    ),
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
