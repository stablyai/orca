import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  type AgentCliUpdateRun,
  type AgentCliUpdateHost
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { isValidAppVersion } from '../../../../../shared/app-lifecycle/identity/app-version'
import { withTimeoutResult } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import {
  agentCliUpdateHostCheckable,
  agentCliUpdateHostKey,
  agentCliUpdateHostOnline,
  agentCliUpdateHostVerifies
} from './agent-cli-update-target'
import {
  readAgentCliUpdateCheckReply,
  reconcileAgentCliUpdateCheck
} from './agent-cli-update-check-reply'

// Chat starts come in bursts; one ask per host in this window is enough.
const CHECK_INTERVAL_MS = 10 * 60_000
// Opening the update list checks sooner; a CLI updated in a terminal sends no finish event.
const OPEN_CHECK_INTERVAL_MS = 10_000

const LOCAL_TARGET = { kind: 'local' } as const

/** A user's Check found update checks off: here (null), or by the owner of `target`. */
function announceChecksOff(target: RuntimeClientTarget | null): void {
  toast.info(
    target === null
      ? translate('agentCliUpdate.checksOffHere', 'CLI update checks are off in Settings.')
      : translate('agentCliUpdate.checksOffOnHost', 'CLI update checks are off on that host.'),
    { id: 'agent-cli-update-checks-off' }
  )
}

export function createAgentCliUpdateChecks(
  get: () => AppState,
  store: StoreApi<AppState>,
  writeHost: (key: string, write: (host: AgentCliUpdateHost) => AgentCliUpdateHost) => void
) {
  const checks = new Map<
    string,
    {
      promise: Promise<void>
      explicit: boolean
      registration: ReturnType<typeof getRuntimeEnvironmentRegistration>
      /** The runs this check was sent after; its answer only reconciles failures among them. */
      runs: Partial<Record<AgentCliUpdateAgent, AgentCliUpdateRun>>
    }
  >()
  const checkedAt = new Map<string, number>()
  const rechecking = new Map<string, Promise<void>>()
  let followsLocal = false
  const hostAnswers = (target: RuntimeClientTarget): boolean =>
    target.kind === 'local' ||
    lastVerifiedRuntimeStatus(
      runtimeStatusSubscriptionsFor(store).readStatuses().get(target.environmentId)
    )?.capabilities?.includes(AGENT_CLI_UPDATE_RUNTIME_CAPABILITY) === true
  // An update run from any window re-checks here at once, so this window drops its older answer.
  const followLocal = (): void => {
    if (followsLocal) {
      return
    }
    followsLocal = true
    const lose = (): void => {
      followsLocal = false
    }
    subscribeRuntimeRpc(LOCAL_TARGET, 'agentCliUpdate.subscribe', null, {
      onEvent: (result) => {
        if (typeof result === 'object' && result !== null && 'agent' in result && result.agent) {
          get().recheckAgentCliUpdates(LOCAL_TARGET)
        }
      },
      onError: lose,
      onClose: lose
    }).catch(lose)
  }
  const checkPastInterval = (
    target: RuntimeClientTarget,
    interval: number,
    explicit = false
  ): Promise<void> => {
    if (get().settings?.checkAgentCliUpdates === false) {
      // Turned off here: nothing is asked, and a user's Check says why instead of doing nothing.
      if (explicit) {
        announceChecksOff(null)
      }
      return Promise.resolve()
    }
    const key = agentCliUpdateHostKey(target)
    const state = get()
    const last = checkedAt.get(key)
    const registration = key ? getRuntimeEnvironmentRegistration(key) : undefined
    if (
      !agentCliUpdateHostCheckable(state, key) ||
      !hostAnswers(target) ||
      (!explicit && !agentCliUpdateHostOnline(state, key))
    ) {
      return Promise.resolve()
    }
    if (target.kind === 'local') {
      followLocal()
    }
    const initialRuns = state.agentCliUpdates.get(key)?.runs ?? {}
    const verifies = agentCliUpdateHostVerifies(state, key)
    // Failures this check may reconcile: those a verifying host verifies, or on a host that
    // cannot verify, a lost reply only a user's Check resolves.
    const reconciles = AGENT_CLI_UPDATE_AGENTS.filter((agent) => {
      const run = initialRuns[agent]
      return (
        run?.phase === 'failed' &&
        (verifies
          ? !!run.targetVersion && isValidAppVersion(run.targetVersion)
          : explicit && !!run.unknown && !run.blocked)
      )
    })
    const verify = verifies ? reconciles : []
    const pending = checks.get(key)
    if (
      pending?.registration === registration &&
      pending &&
      (!explicit ||
        (pending.explicit &&
          reconciles.every((agent) => pending.runs[agent] === initialRuns[agent])))
    ) {
      return pending.promise
    }
    if (!explicit && last !== undefined && !pending && Date.now() - last < interval) {
      return Promise.resolve()
    }
    const sentAt = Date.now()
    checkedAt.set(key, sentAt)
    const current = (): boolean =>
      checks.get(key)?.promise === check &&
      (!key || getRuntimeEnvironmentRegistration(key) === registration)
    const check = withTimeoutResult(
      callRuntimeRpc<AgentCliUpdateCheckResult>(
        target,
        'agentCliUpdate.check',
        { agents: AGENT_CLI_UPDATE_AGENTS, ...(verify.length ? { verify } : {}) },
        {
          timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
          expectedEnvironmentPairingRevision: registration?.revision,
          background: !explicit,
          wake: explicit,
          beforeSend: () => {
            if (
              key &&
              (getRuntimeEnvironmentRegistration(key) !== registration ||
                get().removedRuntimeEnvironmentIds.has(key))
            ) {
              throw new Error('The host pairing changed before the check was sent.')
            }
          }
        }
      ),
      AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS
    )
      .then((reply) => {
        // Turned off while out: the answer must not list offers again.
        if (!current() || get().settings?.checkAgentCliUpdates === false) {
          return
        }
        const answer = reply.ok ? readAgentCliUpdateCheckReply(reply.value) : null
        if (!answer) {
          checkedAt.set(key, 0)
          return
        }
        if (answer.disabled && explicit) {
          announceChecksOff(target)
        }
        const snapshot = { initialRuns, verify, reconciles, verifies, sentAt }
        writeHost(key, (host) => reconcileAgentCliUpdateCheck(host, snapshot, answer, Date.now()))
      })
      .finally(() => {
        if (checks.get(key)?.promise === check) {
          checks.delete(key)
        }
      })
    checks.set(key, {
      promise: check,
      explicit,
      registration,
      runs: initialRuns
    })
    return check
  }

  return {
    checkAgentCliUpdates: (target: RuntimeClientTarget) =>
      checkPastInterval(target, CHECK_INTERVAL_MS),
    checkAgentCliUpdatesOnOpen: (target: RuntimeClientTarget, explicit?: boolean) =>
      checkPastInterval(target, explicit ? 0 : OPEN_CHECK_INTERVAL_MS, explicit),
    forget: (id: string) => {
      checkedAt.delete(id)
      checks.delete(id)
      rechecking.delete(id)
    },
    clear: () => {
      checkedAt.clear()
      checks.clear()
      rechecking.clear()
    },
    recheckAgentCliUpdates: (target: RuntimeClientTarget) => {
      const key = agentCliUpdateHostKey(target)
      // Only a host this window has asked before; an answer still on its way may predate the update.
      if (!checkedAt.has(key) || rechecking.has(key)) {
        return
      }
      const registration = key ? getRuntimeEnvironmentRegistration(key) : undefined
      const pending = (checks.get(key)?.promise ?? Promise.resolve()).then(() => {
        if (rechecking.get(key) !== pending) {
          return
        }
        rechecking.delete(key)
        if (key && getRuntimeEnvironmentRegistration(key) !== registration) {
          return
        }
        checkedAt.set(key, 0)
        return get().checkAgentCliUpdates(target)
      })
      rechecking.set(key, pending)
    }
  }
}
