import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { RECOVERY_WINDOW_MS } from '@/store/terminals/pty/terminal-tab-recovery-ledger'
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

async function failStart(startRetryable = true): Promise<boolean> {
  const generation = captureTerminalPaneRecoveryGeneration(TAB)
  settleTerminalPaneRecovery(TAB, generation, 'failed')
  const remounted = await requestTerminalPaneRecovery({
    tabId: TAB,
    ptyId: null,
    reason: 'spawn-left-pane-unbound',
    startRetryable,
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
async function scheduleOtherRemount(): Promise<void> {
  await requestTerminalPaneRecovery({
    tabId: TAB,
    ptyId: null,
    reason: 'reattach-unverifiable',
    terminalRecoveryGeneration: captureTerminalPaneRecoveryGeneration(TAB),
    terminalRecoveryInstanceId: pane.id
  })
  expect(vi.getTimerCount()).toBe(1)
}

it('withdraws Retry when recovery finds another way on later', async () => {
  await failStart()
  await failStart()
  expect(isStartRetryOffered(TAB)).toBe(true)
  await scheduleOtherRemount()
  expect(isStartRetryOffered(TAB)).toBe(false)
})

it('offers no Retry on giving up while another remount is already scheduled', async () => {
  await failStart()
  settleTerminalPaneRecovery(TAB, captureTerminalPaneRecoveryGeneration(TAB), 'failed')
  await scheduleOtherRemount()
  await failStart()
  expect(isStartRetryOffered(TAB)).toBe(false)
})
