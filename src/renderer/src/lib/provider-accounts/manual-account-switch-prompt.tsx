import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ManualAccountSwitchBlockedLines } from '@/components/provider-accounts/account-switch/ManualAccountSwitchBlockedLines'
import type {
  ManualAccountSwitchAnswerAction,
  ManualAccountSwitchAnswerResult,
  ManualAccountSwitchBlockedGroup,
  ManualAccountSwitchResult
} from '../../../../shared/agent-accounts/manual-account-switch-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type ManualAccountSwitchPrompt = {
  owner: RuntimeClientTarget
  result: ManualAccountSwitchResult & { askId: string }
}

let prompt: ManualAccountSwitchPrompt | null = null
const listeners = new Set<() => void>()
function setPrompt(next: ManualAccountSwitchPrompt | null): void {
  prompt = next
  listeners.forEach((listener) => listener())
}
export const getManualAccountSwitchPrompt = (): ManualAccountSwitchPrompt | null => prompt
export function subscribeManualAccountSwitchPrompt(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function announceBlocked(
  owner: RuntimeClientTarget,
  account: string,
  blocked: readonly ManualAccountSwitchBlockedGroup[]
): void {
  if (blocked.length > 0) {
    toast.warning(
      translate('accounts.manualSwitch.blockedTitle', 'Some terminals stayed off {{account}}', {
        account
      }),
      { description: <ManualAccountSwitchBlockedLines owner={owner} blocked={blocked} /> }
    )
  }
}

/** Shows what the host did with running chats and terminals after this client switched accounts. */
export function presentManualAccountSwitch(
  owner: RuntimeClientTarget,
  result: ManualAccountSwitchResult | undefined
): void {
  if (!result) {
    return
  }
  const { askId } = result
  if (result.decision === 'ask' && askId) {
    setPrompt({ owner, result: { ...result, askId } })
    return
  }
  // A newer switch of the same agent replaced the host's open question.
  if (prompt?.result.provider === result.provider) {
    setPrompt(null)
  }
  announceBlocked(owner, result.targetLabel, result.blocked)
}

/** Closing the dialog answers Don't move once, without saving. */
export function answerManualAccountSwitchPrompt(
  action: ManualAccountSwitchAnswerAction,
  remember: boolean
): void {
  const current = prompt
  if (!current) {
    return
  }
  setPrompt(null)
  const { owner, result } = current
  void callRuntimeRpc<ManualAccountSwitchAnswerResult>(
    owner,
    'accounts.answerRunningSessions',
    { askId: result.askId, action, ...(remember ? { remember: true } : {}) },
    { timeoutMs: 30_000 }
  ).then(
    (reply) => {
      announceBlocked(owner, result.targetLabel, reply.blocked)
      if (reply.preferenceSaved === false) {
        toast.error(
          translate(
            'accounts.manualSwitch.saveFailed',
            "Couldn't save your choice. Change it in Settings → Accounts."
          )
        )
      }
    },
    (error: unknown) => {
      console.warn('[manual-account-switch] answer failed:', error)
      toast.error(
        translate('accounts.manualSwitch.answerFailed', "Couldn't move chats and terminals.")
      )
    }
  )
}
