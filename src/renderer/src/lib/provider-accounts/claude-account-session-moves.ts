import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { claudeLaunchAccountId } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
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
import { claudeAccountMovePromptStore as prompts } from './claude-account-move-prompt'
import { warnRunningSessionsUnchecked } from './account-switch-unchecked-toast'
import { restartClaudeWslSessions } from './claude-wsl-account-switch'

// Listing waits for a running move (30s) and reads each session.
const LIST_TIMEOUT_MS = 120_000
const MAX_STATUS_WAIT_MS = 10_000
const picks = new Map<string, number>()

type ClaudeAccountSnapshot = Parameters<typeof getClaudeAccountLabel>[0]
type Switched = {
  owner: RuntimeClientTarget
  target: CodexAccountSelectionTarget
  before: { state: ClaudeAccountSnapshot; accountId: string | null }
  after: { state: ClaudeAccountSnapshot; accountId: string | null }
} & Pick<ClaudeAccountSelectResult, 'manualSwitchId'> & {
    /** What an older server did with its own running sessions. */
    hostMove?: ClaudeHostRunningSessionsMove
  }

/** Asks about the Claude sessions a pick left on other accounts. `show-confirmation`: nothing asked. */
export async function askAboutClaudeSessions(
  args: Switched
): Promise<'show-confirmation' | 'handled'> {
  const { owner, after, manualSwitchId } = args
  if (owner.kind === 'local' && args.target.runtime === 'wsl') {
    const side = ({ state, accountId }: Switched['after']) => ({
      id: claudeLaunchAccountId(state, accountId),
      label: getClaudeAccountLabel(state, accountId)
    })
    return restartClaudeWslSessions({
      target: args.target,
      from: side(args.before),
      to: side(after)
    })
  }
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
    return current() ? 'show-confirmation' : 'handled'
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
            if (current()) {
              toast.error(claudeAccountSwitchCopy().updateFailed)
            }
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
    if (!current()) {
      return
    }
    if ('offerId' in reply) {
      // A stopped terminal started again meanwhile, so the question now warns about interrupting it.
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
      // A later pick asks about what is left itself.
      if (!current()) {
        return
      }
      if (!status) {
        failures += 1
        continue
      }
      if (status.action !== 'progress') {
        break
      }
      failures = 0
      if (status.done) {
        const left = Object.values(status.skipped).reduce<number>((n, m) => n + (m ?? 0), 0)
        warnNotMoved(left, status.skipped.busy ?? 0, accountLabel)
        return
      }
    }
    // Orca restarted, or stopped answering, before it could say how the move ended.
    warnRunningSessionsUnchecked('claude')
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
