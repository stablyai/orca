import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  RECOVERY_COOLDOWN_MS,
  RECOVERY_WINDOW_MS
} from '@/store/terminals/pty/terminal-tab-recovery-ledger'
import { isStartRetryOffered } from './manual-recovery-offer'
import {
  captureTerminalPaneRecoveryGeneration,
  registerTerminalPaneRecoveryInstance,
  requestTerminalPaneRecovery,
  settleTerminalPaneRecovery
} from './terminal-pane-recovery'

const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
let pane: ReturnType<typeof registerTerminalPaneRecoveryInstance>

// Each remount replaces the pane, as the generation key does.
function mount(): void {
  pane?.unregister()
  pane = registerTerminalPaneRecoveryInstance(TAB, LEAF)
}

let stillFailed = true

async function failStart(retryable = true): Promise<boolean> {
  const generation = captureTerminalPaneRecoveryGeneration(TAB)
  settleTerminalPaneRecovery(TAB, generation, 'failed')
  const remounted = await requestTerminalPaneRecovery({
    tabId: TAB,
    ptyId: null,
    reason: 'spawn-left-pane-unbound',
    startRetryable: () => retryable && stillFailed,
    terminalRecoveryGeneration: generation,
    terminalRecoveryInstanceId: pane.id
  })
  if (remounted) {
    mount()
  }
  return remounted
}

async function clickRetry(): Promise<void> {
  expect(
    await requestTerminalPaneRecovery({
      tabId: TAB,
      ptyId: null,
      reason: 'spawn-left-pane-unbound',
      trigger: 'user'
    })
  ).toBe(true)
  mount()
}

/** A remount from outside recovery, such as returning to a workspace whose terminals are dead. */
function remountFromOutside(): void {
  useAppStore.getState().remountTerminalTabForRecovery(TAB)
  mount()
}

beforeEach(() => {
  vi.useFakeTimers()
  stillFailed = true
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  useAppStore.setState({
    tabsByWorktree: {
      w: [
        {
          id: TAB,
          worktreeId: 'w',
          title: '',
          customTitle: null,
          color: null,
          ptyId: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  })
  mount()
})

afterEach(() => {
  pane.unregister()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('allows automatic recovery again only after the failed pane confirms its owner retry', () => {
  const remount = useAppStore.getState().remountTerminalTabForRecovery
  const request = { reason: 'input-undeliverable', trigger: 'automatic', now: Date.now() } as const
  expect(remount(TAB, request).remounted).toBe(true)
  const generation = captureTerminalPaneRecoveryGeneration(TAB)
  const paneKey = `${TAB}:${LEAF}`
  settleTerminalPaneRecovery(TAB, generation, 'failed', { paneKey })

  // The payload can still be superseded after the early success. A sibling can also reopen first.
  settleTerminalPaneRecovery(TAB, generation, 'success', { paneKey })
  settleTerminalPaneRecovery(TAB, generation, 'success', {
    paneKey: `${TAB}:other`,
    ownerRetryConfirmed: true
  })
  const next = { ...request, generation, now: request.now + RECOVERY_WINDOW_MS + 1 }
  expect(remount(TAB, next)).toEqual({ remounted: false, declinedBy: 'settled-failure' })

  settleTerminalPaneRecovery(TAB, generation, 'success', { paneKey, ownerRetryConfirmed: true })
  expect(remount(TAB, next).remounted).toBe(true)
})

it('offers Retry only after the automatic remount failed too', async () => {
  expect(await failStart()).toBe(true)
  expect(isStartRetryOffered(TAB)).toBe(false)
  expect(await failStart()).toBe(false)
  expect(isStartRetryOffered(TAB)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('never offers Retry for a start that may not be repeated', async () => {
  await failStart(false)
  await failStart(false)
  expect(isStartRetryOffered(TAB)).toBe(false)
})

it('offers no Retry while recovery has a remount scheduled', async () => {
  await failStart()
  await failStart()
  remountFromOutside()
  expect(isStartRetryOffered(TAB)).toBe(false)
  expect(await failStart()).toBe(false)
  expect(vi.getTimerCount()).toBe(1)
  expect(isStartRetryOffered(TAB)).toBe(false)
})

it('leaves the capped tab to the Reconnect banner and its timer', async () => {
  await failStart()
  await failStart()
  await clickRetry()
  await failStart()
  expect(isStartRetryOffered(TAB)).toBe(true)
  await clickRetry()
  await failStart()
  expect(vi.getTimerCount()).toBe(1)
  expect(isStartRetryOffered(TAB)).toBe(false)
  // The timer's own request is declined for good, with the banner still up.
  await vi.advanceTimersByTimeAsync(RECOVERY_WINDOW_MS)
  expect(vi.getTimerCount()).toBe(0)
  expect(isStartRetryOffered(TAB)).toBe(false)
})

/** Another reason inside the cooldown: recovery schedules a remount of the tab. */
async function scheduleOther(
  reason: 'reattach-unverifiable' | 'input-undeliverable'
): Promise<void> {
  await requestTerminalPaneRecovery({
    tabId: TAB,
    ptyId: null,
    reason,
    terminalRecoveryGeneration: captureTerminalPaneRecoveryGeneration(TAB),
    terminalRecoveryInstanceId: pane.id
  })
  expect(vi.getTimerCount()).toBe(1)
}

it('hides Retry when recovery finds another way on later', async () => {
  await failStart()
  await failStart()
  expect(isStartRetryOffered(TAB)).toBe(true)
  await scheduleOther('reattach-unverifiable')
  expect(isStartRetryOffered(TAB)).toBe(false)
})

it('offers no Retry on giving up while another remount is already scheduled', async () => {
  await failStart()
  settleTerminalPaneRecovery(TAB, captureTerminalPaneRecoveryGeneration(TAB), 'failed')
  await scheduleOther('reattach-unverifiable')
  await failStart()
  expect(isStartRetryOffered(TAB)).toBe(false)
})

it('shows Retry again when the scheduled request could not remount the pane', async () => {
  await failStart()
  await failStart()
  // A key typed into the dead pane: there is no terminal behind it, so nothing remounts.
  await scheduleOther('input-undeliverable')
  expect(isStartRetryOffered(TAB)).toBe(false)
  await vi.advanceTimersByTimeAsync(RECOVERY_COOLDOWN_MS)
  expect(vi.getTimerCount()).toBe(0)
  expect(isStartRetryOffered(TAB)).toBe(true)
})

it('offers no Retry from a late timer once the pane connected again', async () => {
  await failStart()
  await failStart()
  await clickRetry()
  await failStart()
  await clickRetry()
  await failStart()
  stillFailed = false
  pane.withdrawManualOffer()
  await vi.advanceTimersByTimeAsync(RECOVERY_WINDOW_MS)
  expect(isStartRetryOffered(TAB)).toBe(false)
})
