import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
export { startStructuredAgentSessionIdleCompaction as startIdleCompaction } from './structured-agent-session-idle-compaction'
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
import {
  sameAccountHome,
  usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'
import {
  automaticSwitchCutIdentity,
  type AutomaticAccountSwitchCut
} from '../../../providers/accounts/automatic-account-switch'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { writeStructuredAgentSessionOrcaNote } from '../structured-agent-session-orca-note'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { modelFallbackNotice } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback-notice'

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
  // Skip re-probing unchanged cuts across 10s sweeps until state changes or backoff elapses.
  const UNCHANGED_SKIP_MS = 300_000
  const FAILURE_SKIP_MS = 60_000
  const skipped = new Map<AutomaticAccountSwitchProvider, { stamp: string; until: number }>()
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
    let agyCommit: AbortSignal | undefined
    const isCurrent = ({ id, record, cut }: AutomaticAccountSwitchCut) => {
      const live = store.getRecord(id)
      return (
        active() &&
        !cancelling(id, cut) &&
        (record.provider !== 'antigravity' || !agyCommit?.aborted) &&
        live !== null &&
        live.provider === record.provider &&
        live.location.executionHostId === record.location.executionHostId &&
        live.location.workspaceId === record.location.workspaceId &&
        live.location.wslDistro === record.location.wslDistro &&
        live.lease?.runtimeFence === record.lease?.runtimeFence &&
        live.launchedAccount?.fence === record.launchedAccount?.fence &&
        live.launchedAccount?.accountId === record.launchedAccount?.accountId &&
        (live.launchedAccount?.accountHome === record.launchedAccount?.accountHome ||
          (live.launchedAccount?.accountHome !== undefined &&
            record.launchedAccount?.accountHome !== undefined &&
            sameAccountHome(
              live.launchedAccount.accountHome,
              record.launchedAccount.accountHome
            ))) &&
        sameAccountHome(live.accountHome, record.accountHome) &&
        live.launchDirectory === record.launchDirectory &&
        isDeepStrictEqual(live.providerHandleChain, record.providerHandleChain) &&
        live.options?.model === record.options?.model &&
        isUsageLimitChatOpen(store, id) &&
        !cancelsCut(live.usageLimitContinueCancel, cut) &&
        !auto.isWorkspaceAsleep(live.location.workspaceId, live.location.executionHostId)
      )
    }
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
        const { home, accountId } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
        if (home) {
          const entry: AutomaticAccountSwitchCut = {
            id,
            record,
            cut: { ...cut, turnEndedAt },
            home,
            ...(accountId !== undefined ? { launchedAccountId: accountId } : {})
          }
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
            skipped.delete(provider)
            continue
          }
          const now = context.now()
          const stateKey =
            auto.automaticSwitchStateKey?.(provider, now) ?? auto.accountWitness?.(provider) ?? ''
          const stamp = `${currentAfter}|${stateKey}|${candidates
            .map((c) => automaticSwitchCutIdentity(c.id, c.cut))
            .join(',')}`
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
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
          if (auto.isAccountMutationIdle?.(provider) === false) {
            continue
          }
          let failed = false
          const moved = await switchAccountAfterLimit({
            provider,
            hostId: store.hostId,
            cuts: candidates,
            isCurrent,
            commitAtCut
          }).catch((error) => {
            failed = true
            warn(error)
            return undefined
          })
          if (moved) {
            skipped.delete(provider)
          } else if (
            auto.isAccountMutationIdle?.(provider) !== false &&
            (failed || (auto.automaticSwitchAfter?.(provider) ?? Infinity) === currentAfter)
          ) {
            skipped.set(provider, {
              stamp,
              until: now + (failed ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS)
            })
          }
          // Marked before the next sweep sends Continue, so that send already runs on the fallback.
          for (const chat of moved?.modelFallback?.chats ?? []) {
            const from = chat.record.options?.model
            if (!from || !isCurrent(chat)) {
              continue
            }
            const fallback = {
              from,
              to: moved!.modelFallback!.to,
              turnItemId: chat.cut.turnItemId,
              at: now
            }
            await store
              .updateRecord(chat.id, { kind: 'model-fallback', fallback, now })
              .then(() =>
                writeStructuredAgentSessionOrcaNote(
                  host,
                  chat.id,
                  `model-fallback:${chat.cut.turnItemId}`,
                  {
                    kind: 'status',
                    text: modelFallbackNotice(chat.record.provider, fallback),
                    tone: 'notice',
                    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
                  }
                )
              )
              .catch(warn)
          }
          if (moved && active() && isUsageLimitChatOpen(store, moved.id)) {
            const { id, cut } = moved
            const agent =
              provider === 'claude' ? 'Claude' : provider === 'codex' ? 'Codex' : 'Antigravity'
            await writeStructuredAgentSessionOrcaNote(
              host,
              id,
              `automatic-switch:${cut.turnItemId}`,
              {
                kind: 'status',
                text: moved.reserveCrunch
                  ? `Moved to ${moved.movedTo} from the reserve because the regular accounts are out of quota or cooling down.`
                  : moved.movedTo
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
