import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Toaster } from '../../ui/sonner'
import {
  presentManualAccountSwitch,
  type ManualAccountSwitchPrompt
} from '@/lib/provider-accounts/manual-account-switch-prompt'
import {
  groupManualAccountSwitchBlocked,
  type ManualAccountSwitchBlockedReason,
  type ManualAccountSwitchCounts
} from '../../../../../shared/agent-accounts/manual-account-switch-types'
import ManualAccountSwitchDialog from './ManualAccountSwitchDialog'

const LOCAL = { kind: 'local' } as const

const ask = (
  counts: ManualAccountSwitchCounts & Partial<Record<'limitStopped' | 'busy', number>>,
  blocked: ManualAccountSwitchBlockedReason[] = []
): ManualAccountSwitchPrompt => ({
  owner: LOCAL,
  result: {
    decision: 'ask',
    provider: 'claude',
    generation: 'claude:1',
    askId: 'claude:1',
    targetAccountId: 'acct-b',
    targetLabel: 'Personal',
    counts,
    blocked: groupManualAccountSwitchBlocked(blocked),
    limitedMoved: 0,
    keptCount: 0
  }
})

const dialog = (prompt: ManualAccountSwitchPrompt) =>
  defineFixture({
    width: 640,
    render: () => <ManualAccountSwitchDialog prompt={prompt} onAnswer={() => {}} />
  })

export const chatsOnly = dialog(ask({ chats: 2, terminals: 0, workers: 0 }))
export const oneChat = dialog(ask({ chats: 1, terminals: 0, workers: 0 }))
export const terminalsOnly = dialog(ask({ chats: 0, terminals: 3, workers: 0 }))
export const mixedWithWorkers = dialog(ask({ chats: 2, terminals: 3, workers: 2 }))
export const mixedLimitStopped = dialog(
  ask({ chats: 2, terminals: 3, workers: 1, limitStopped: 2, busy: 1 })
)
export const allStopped = dialog(
  ask({ chats: 1, terminals: 2, workers: 0, limitStopped: 3, busy: 0 })
)
export const withBlocked = dialog(
  ask({ chats: 1, terminals: 2, workers: 0 }, [
    'terminal_draft',
    'terminal_draft',
    'codex_history_isolated',
    'opencode_separate_profile',
    'unverified_conversation'
  ])
)

const REASONS: ManualAccountSwitchBlockedReason[] = [
  'terminal_draft',
  'codex_history_isolated',
  'opencode_separate_profile',
  'unverified_conversation'
]

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The account notice for a switch that moved or kept everything else, one line per reason.
export const notice = defineFixture({
  // A toast sits at the window's corner, so the scene shoots the whole window.
  width: 1280,
  interact: async () => {
    presentManualAccountSwitch(LOCAL, {
      ...ask({ chats: 0, terminals: 0, workers: 0 }, REASONS).result,
      decision: 'move'
    })
    for (let tries = 0; tries < 60 && !document.querySelector('[data-sonner-toast]'); tries++) {
      await pause(50)
    }
    await pause(500)
  },
  render: () => (
    <>
      <div className="h-[900px]" />
      <Toaster toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
})
