import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import {
  readMigratedSavedUsageLimitCut,
  readSavedUsageLimitCut,
  usageLimitContinueIdentity,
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
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { writeStructuredAgentSessionOrcaNote } from '../structured-agent-session-orca-note'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { readSystemMemoryLevel } from '../../../memory/system-memory-pressure'
import { AutomaticSwitchRetries } from './structured-agent-session-switch-retries'

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  beginAccountSwitch?: ReturnType<typeof beginAccountSwitch>
  switchRetries?: AutomaticSwitchRetries
}
function beginAccountSwitch(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>,
  retries: AutomaticSwitchRetries
) {
  const { store, usageLimitAutoContinue: auto, logger, journalDatabase } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  return (running: () => boolean, cancelling: (id: string, cut: HostUsageLimitCut) => boolean) => {
    const active = () => running() && auto?.isAccountSwitchingEnabled?.() === true
    if (!auto?.automaticSwitchAfter || !auto.switchAccountAfterLimit || !active()) {
      return
    }
    const after = {
      claude: auto.automaticSwitchAfter('claude'),
      codex: auto.automaticSwitchAfter('codex'),
      antigravity: auto.automaticSwitchAfter('antigravity')
    }
    if (!Object.values(after).some(Number.isFinite)) {
      return
    }
    const { switchAccountAfterLimit } = auto
    const cuts: Record<AutomaticAccountSwitchProvider, AutomaticAccountSwitchCut[]> = {
      claude: [],
      codex: [],
      antigravity: []
    }
    const agyQuotaLaunch = ({ id, cut }: AutomaticAccountSwitchCut) =>
      cut.fence === undefined
        ? undefined
        : context.deps.adapter.agyQuotaLaunch?.(id, cut.fence, cut.turnItemId)
    let agyCommit: AbortSignal | undefined
    const isCurrent = ({ id, record, cut }: AutomaticAccountSwitchCut) =>
      active() &&
      !cancelling(id, cut) &&
      (record.provider !== 'antigravity' || !agyCommit?.aborted) &&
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
          (record.provider !== 'claude' &&
            record.provider !== 'codex' &&
            record.provider !== 'antigravity') ||
          record.location.executionHostId !== store.hostId ||
          record.location.wslDistro !== null ||
          turnEndedAt <= after[record.provider]
        ) {
          return
        }
        const { home } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
        if (home) {
          const entry = { id, record, cut: { ...cut, turnEndedAt }, home }
          if (isCurrent(entry)) {
            cuts[record.provider].push(entry)
          }
        }
      },
      apply: async () => {
        for (const provider of ['claude', 'codex', 'antigravity'] as const) {
          const currentAfter = auto.automaticSwitchAfter?.(provider) ?? Infinity
          const candidates = cuts[provider].filter(
            (candidate) => candidate.cut.turnEndedAt > currentAfter && isCurrent(candidate)
          )
          if (!candidates.length || !active()) {
            retries.clear(provider)
            continue
          }
          const now = context.now()
          let through = 0
          let resetAt = Infinity
          for (const { cut } of candidates) {
            through = Math.max(through, cut.turnEndedAt)
            if (cut.resetsAt !== undefined && cut.resetsAt > now) {
              resetAt = Math.min(resetAt, cut.resetsAt)
            }
          }
          const attempt = retries.begin(provider, now, through, resetAt)
          if (!attempt) {
            continue
          }
          const commitAtCut = <T>(trigger: AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard =
                provider === 'antigravity' ? context.acquireAborts.begin(trigger.id) : undefined
              agyCommit = guard?.signal
              try {
                const read = await (context.sessions.has(trigger.id)
                  ? readLoadedCut(trigger.id)
                  : readSavedUsageLimitCut(journalDatabase, trigger.id))
                if (!read || read.fence !== trigger.cut.fence || !isCurrent(trigger)) {
                  return undefined
                }
                const currentCut =
                  read.chain === 0 &&
                  read.turnEndedAt === trigger.cut.turnEndedAt &&
                  usageLimitContinueIdentity(read) === usageLimitContinueIdentity(trigger.cut)
                return currentCut ? await run() : undefined
              } finally {
                guard?.end()
                agyCommit = undefined
              }
            })
          const request = {
            provider,
            hostId: store.hostId,
            cuts: candidates,
            isCurrent,
            agyQuotaLaunch,
            commitAtCut
          }
          const moved = await switchAccountAfterLimit(request).catch(warn)
          if (!moved && attempt.read) {
            void auto
              .refreshSwitchUsage?.(
                {
                  ...request,
                  isCurrent: (candidate) =>
                    isCurrent(candidate) && auto.automaticSwitchAfter?.(provider) === currentAfter
                },
                async (trigger, read) => {
                  const guard = context.acquireAborts.begin(trigger.id, false, true)
                  try {
                    await read(AbortSignal.any([guard.signal, retries.readAborts.signal]))
                  } finally {
                    guard.end()
                  }
                }
              )
              .catch(warn)
          }
          if (moved && active() && isUsageLimitChatOpen(store, moved.id)) {
            retries.clear(provider)
            const { id, cut } = moved
            const agent = provider === 'claude' ? 'Claude' : 'Codex'
            await writeStructuredAgentSessionOrcaNote(
              host,
              id,
              `automatic-switch:${cut.turnItemId}`,
              {
                kind: 'status',
                text: moved.movedTo
                  ? `Moved to ${moved.movedTo}.`
                  : `Switched this host to the next ${agent} account automatically.`,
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
  const switchRetries = new AutomaticSwitchRetries()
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
    beginAccountSwitch: beginAccountSwitch(
      context,
      host,
      delivery.readUsageLimitCut,
      switchRetries
    ),
    switchRetries,
    now: context.now,
    memoryLevel: () => readSystemMemoryLevel()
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
