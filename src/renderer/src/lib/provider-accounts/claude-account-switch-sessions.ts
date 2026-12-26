import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ClaudeAccountSelectResult,
  ClaudeHostRunningSessionsMove
} from '../../../../shared/agent-accounts/managed-account-types'
import type { SessionMoveReply } from '../../../../shared/agent-accounts/usage-limited-switch'
import { claudeAccountSwitchCopy } from './account-switch-copy'
import {
  announceHostAccountMove,
  dismissHostAskToast,
  heldBusyOrFreshNote
} from './account-switch-toasts'
import { getClaudeAccountLabel } from './claude-account-label'
import { claudeAccountMovePromptStore as prompts } from './claude-account-switch-prompt'

// Listing waits for a running move (30s) and reads each session.
const LIST_TIMEOUT_MS = 120_000
const MAX_STATUS_WAIT_MS = 10_000
const picks = new Map<string, number>()

type ClaudeAccountSnapshot = Parameters<typeof getClaudeAccountLabel>[0]
type Switched = {
  owner: RuntimeClientTarget
  before: { state: ClaudeAccountSnapshot; accountId: string | null }
  after: { state: ClaudeAccountSnapshot; accountId: string | null }
} & Pick<ClaudeAccountSelectResult, 'manualSwitchId'> & {
    /** What an older server did with its own running sessions. */
    hostMove?: ClaudeHostRunningSessionsMove
  }

/** Asks about the Claude sessions a pick left on other accounts. `show-confirmation`: nothing asked. */
export async function handleRunningClaudeSessionsAfterSwitch(
  args: Switched
): Promise<'show-confirmation' | 'handled'> {
  const { owner, after, manualSwitchId } = args
  const ownerKey = owner.kind === 'local' ? 'local' : owner.environmentId
  const pick = (picks.get(ownerKey) ?? 0) + 1
  picks.set(ownerKey, pick)
  const current = (): boolean => picks.get(ownerKey) === pick
  const askToastId = `claude-account-switch-host-ask:${ownerKey}`
  dismissHostAskToast(askToastId)
  if (!manualSwitchId) {
    return askOlderServer(args, current, askToastId)
  }
  const accountLabel = getClaudeAccountLabel(after.state, after.accountId)
  const selection = { version: 1, provider: 'claude', accountId: after.accountId } as const
  try {
    const reply = await callRuntimeRpc(
      owner,
      'accounts.usageLimitedAgents',
      { ...selection, manualSwitchId },
      { timeoutMs: LIST_TIMEOUT_MS }
    )
    if (reply.action !== 'offer' || !('offerId' in reply) || !current()) {
      return current() ? 'show-confirmation' : 'handled'
    }
    ask(reply)
    return 'handled'
  } catch (error) {
    // Not asking keeps every session where it is; the same pick asks again.
    console.warn('[claude-account-switch] could not list the sessions to move:', error)
    return 'show-confirmation'
  }

  function ask(offer: Extract<SessionMoveReply, { action: 'offer' }>): void {
    const { offerId: id, count, liveCount, terminalCount = 0 } = offer
    prompts.set({
      id,
      accountLabel,
      count,
      liveCount,
      terminalCount,
      answer: (move) => {
        prompts.set(null)
        if (move) {
          void moveAll(offer).catch((error: unknown) => {
            console.error('[claude-account-switch] could not move sessions:', error)
            toast.error(claudeAccountSwitchCopy().updateFailed)
          })
        }
      }
    })
  }

  async function moveAll(offer: Extract<SessionMoveReply, { action: 'offer' }>): Promise<void> {
    const reply = await callRuntimeRpc(
      owner,
      'accounts.continueLimitedAgents',
      { ...selection, offerId: offer.offerId },
      { timeoutMs: LIST_TIMEOUT_MS }
    )
    if ('offerId' in reply) {
      // A sleeping session started meanwhile, so the question now warns about interrupting it.
      ask(reply)
      return
    }
    if (reply.action === 'none') {
      warnNotMoved(offer.count, 0, accountLabel)
      return
    }
    let failures = 0
    for (let wait = 500; failures < 5; wait = Math.min(wait * 2, MAX_STATUS_WAIT_MS)) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      const status = await callRuntimeRpc(
        owner,
        'accounts.usageLimitedAgents',
        { ...selection, statusId: offer.offerId },
        { timeoutMs: LIST_TIMEOUT_MS }
      ).catch(() => null)
      if (!status) {
        failures += 1
        continue
      }
      failures = 0
      // A later pick asks about what is left itself.
      if (status.action !== 'progress' || !current()) {
        return
      }
      if (status.done) {
        const { stopped = 0, unconfirmed = 0, ...left } = status.skipped
        const stayed = Object.values(left).reduce<number>((n, m) => n + (m ?? 0), 0)
        warnNotMoved(stayed, left.busy ?? 0, accountLabel)
        warnMayHaveStopped(stopped + unconfirmed)
        return
      }
    }
  }
}

function warnNotMoved(count: number, busy: number, account: string): void {
  if (count > 0) {
    toast.warning(
      claudeAccountSwitchCopy().reviewBody(count, account),
      busy > 0 ? { description: heldBusyOrFreshNote(busy, busy, 0) } : undefined
    )
  }
}

/** Their move began, so "not moved" could be wrong. */
function warnMayHaveStopped(count: number): void {
  if (count > 0) {
    toast.warning(
      translate(
        'accounts.moveSessions.mayHaveStopped',
        '{{count}} Claude sessions may have stopped during the move.',
        { count, defaultValue_one: '{{count}} Claude session may have stopped during the move.' }
      )
    )
  }
}

/** A server without the question reports what it left running; its toast's Restart answers it. */
function askOlderServer(
  { owner, before, after, hostMove }: Switched,
  current: () => boolean,
  toastId: string
): 'show-confirmation' | 'handled' {
  return announceHostAccountMove(
    claudeAccountSwitchCopy(),
    hostMove,
    {
      previous: getClaudeAccountLabel(before.state, before.accountId),
      next: getClaudeAccountLabel(after.state, after.accountId)
    },
    async () => {
      if (!current()) {
        return undefined
      }
      const reply = await callRuntimeRpc(
        owner,
        'accounts.selectClaude',
        {
          accountId: after.accountId,
          runningSessions: 'restart',
          answersAsk: true,
          ...(hostMove?.askId ? { answersAskId: hostMove.askId } : {})
        },
        { timeoutMs: 30_000 }
      )
      return reply.runningSessions
    },
    toastId
  )
}
