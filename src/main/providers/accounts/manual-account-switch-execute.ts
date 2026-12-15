import type {
  ManualAccountSwitchBlockedReason,
  ManualAccountSwitchClientMode,
  ManualAccountSwitchCounts
} from '../../../shared/agent-accounts/manual-account-switch-types'
import type { retireLegacyAccountSwitchSettingsPatch } from '../../../shared/settings/account-switch-running-sessions-migration'
import type { AutomaticAccountSwitchProvider } from '../../../shared/settings/host-owned-settings'
import type {
  KeptAccountChildGuard,
  OutgrownAccountReleaseOutcome
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'
import type { AutomaticPaneHolderStore } from '../../runtime/session-lifecycle/projection/automatic-pane-holders'
import {
  classifyPaneForAccountMove,
  moveSingleAgentPane,
  type DeferredPaneAccountMoveTracker,
  type SinglePaneAccountMoveDeps,
  type SinglePaneMoveOutcome
} from '../../runtime/session-lifecycle/projection/single-pane-account-move'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from './automatic-switch-adapter'

export type LiveManualSwitchChat = {
  sessionId: string
  fence: number
  isWorker: boolean
  isAlreadyLimited: boolean
  isBusy?: boolean
}
export type ManualAccountSwitchSelectionInput = {
  provider: AutomaticAccountSwitchProvider
  previousAccountId: string | null
  targetAccountId: string | null
  targetLabel: string
  mode: ManualAccountSwitchClientMode
  initiatorId: string
  beforeDismissLimitFloor?: () => void
}
export type ManualAccountSwitchHandlerDeps = {
  readRawSettings: () => Readonly<Record<string, unknown>>
  savePreference: (patch: ReturnType<typeof retireLegacyAccountSwitchSettingsPatch>) => void
  terminalAdapter: (p: AutomaticAccountSwitchProvider) => AutomaticSwitchTerminalAdapter | undefined
  currentHostAccount: (p: AutomaticAccountSwitchProvider) => string | null
  paneMoveDeps: SinglePaneAccountMoveDeps
  holders?: AutomaticPaneHolderStore
  keepGuard?: KeptAccountChildGuard
  listLiveOffAccountChats: (
    p: AutomaticAccountSwitchProvider,
    target: string | null
  ) => Promise<readonly LiveManualSwitchChat[]>
  releaseChatOffAccount: (
    id: string,
    committed: () => boolean
  ) => Promise<OutgrownAccountReleaseOutcome>
  isChatFenceLive: (id: string, fence: number) => boolean
  isWorkerPane?: (paneKey: string) => boolean
  isLimitedPane?: (paneKey: string) => boolean
  recoverAlreadyLimitedChat?: (id: string) => Promise<boolean>
  onLatePaneSettled?: (paneKey: string, outcome: SinglePaneMoveOutcome) => void
}

export type DeferredManualSwitchChat = {
  provider: AutomaticAccountSwitchProvider
  generation: string
  fence: number
  target: string | null
}

export const zeroManualSwitchCounts = (): ManualAccountSwitchCounts => ({
  chats: 0,
  terminals: 0,
  workers: 0
})

export const emptyManualSwitchResult = (
  provider: AutomaticAccountSwitchProvider,
  generation: string,
  targetAccountId: string | null,
  targetLabel: string
) => ({
  decision: 'none' as const,
  provider,
  generation,
  targetAccountId,
  targetLabel,
  counts: zeroManualSwitchCounts(),
  blocked: [],
  limitedMoved: 0,
  keptCount: 0
})

const bump = (c: ManualAccountSwitchCounts, k: 'chats' | 'terminals', w: boolean) => {
  c[k] += 1
  if (w) {
    c.workers += 1
  }
}

async function runBounded<T>(
  items: readonly T[],
  limit: number,
  ok: () => boolean,
  run: (item: T) => Promise<void>
) {
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length && ok()) {
        await run(items[i++]!)
      }
    })
  )
}

type ManualSwitchPaneEntry = {
  pane: AutomaticSwitchTerminalPane
  isWorker: boolean
  isAlreadyLimited: boolean
}

export async function collectManualSwitchPanes(
  provider: AutomaticAccountSwitchProvider,
  targetAccountId: string | null,
  terminal: AutomaticSwitchTerminalAdapter | undefined,
  deps: Pick<
    ManualAccountSwitchHandlerDeps,
    'holders' | 'paneMoveDeps' | 'isWorkerPane' | 'isLimitedPane'
  >
) {
  const actionablePanes: (ManualSwitchPaneEntry & { isBusy: boolean })[] = []
  const draftPanes: ManualSwitchPaneEntry[] = []
  const blockedReasons: ManualAccountSwitchBlockedReason[] = []
  if (!terminal) {
    return { actionablePanes, draftPanes, blockedReasons }
  }
  const scanned = deps.holders
    ? await deps.holders.scan(provider, terminal, targetAccountId)
    : { panes: await terminal.panes(), snapshot: undefined }
  const seen = new Set<string>()
  for (const pane of scanned.panes) {
    if (seen.has(pane.paneKey)) {
      continue
    }
    seen.add(pane.paneKey)
    const isShared = pane.session
      ? (scanned.snapshot?.holders.get(pane.session.id) ?? 0) > 1
      : false
    const cls = classifyPaneForAccountMove(
      pane,
      terminal,
      targetAccountId,
      deps.paneMoveDeps,
      isShared
    )
    if (cls.kind === 'blocked') {
      blockedReasons.push(cls.reason)
    } else if (cls.kind === 'deferred' && cls.reason === 'terminal_draft') {
      blockedReasons.push('terminal_draft')
      draftPanes.push({
        pane,
        isWorker: deps.isWorkerPane?.(pane.paneKey) === true,
        isAlreadyLimited: deps.isLimitedPane?.(pane.paneKey) === true
      })
    } else if (cls.kind !== 'skipped') {
      actionablePanes.push({
        pane,
        isWorker: deps.isWorkerPane?.(pane.paneKey) === true,
        isAlreadyLimited: deps.isLimitedPane?.(pane.paneKey) === true,
        isBusy: cls.kind === 'deferred' && cls.reason === 'busy'
      })
    }
  }
  return { actionablePanes, draftPanes, blockedReasons }
}

export function deferDraftManualSwitchPanes(
  deferredPanes: DeferredPaneAccountMoveTracker,
  provider: AutomaticAccountSwitchProvider,
  generation: string,
  targetAccount: string | null,
  terminal: AutomaticSwitchTerminalAdapter | undefined,
  draftPanes: readonly { pane: AutomaticSwitchTerminalPane; isAlreadyLimited: boolean }[]
): void {
  if (terminal) {
    for (const { pane, isAlreadyLimited: continueAfterLimit } of draftPanes) {
      if (pane.session) {
        deferredPanes.defer({
          provider,
          paneKey: pane.paneKey,
          ptyId: pane.pty.ptyId,
          incarnationId: pane.pty.incarnationId ?? null,
          sessionId: pane.session.id,
          targetAccount,
          generation,
          continueAfterLimit,
          terminal
        })
      }
    }
  }
}

export const resolveLivePendingPanes = (
  panes: readonly {
    paneKey: string
    ptyId: string
    incarnationId: string | null
    sessionId: string
    isWorker: boolean
    isAlreadyLimited: boolean
  }[],
  terminal: AutomaticSwitchTerminalAdapter | undefined
) =>
  panes.flatMap((ref) => {
    const cur = terminal?.paneForKey?.(ref.paneKey)
    return cur?.pty.ptyId === ref.ptyId &&
      (cur.pty.incarnationId ?? null) === ref.incarnationId &&
      cur.session?.id === ref.sessionId
      ? [{ pane: cur, isWorker: ref.isWorker, isAlreadyLimited: ref.isAlreadyLimited }]
      : []
  })

export async function executeManualSwitchMove(
  input: Pick<
    ManualAccountSwitchHandlerDeps,
    'paneMoveDeps' | 'holders' | 'releaseChatOffAccount' | 'recoverAlreadyLimitedChat'
  > & {
    provider: AutomaticAccountSwitchProvider
    generation: string
    targetAccountId: string | null
    chats: readonly LiveManualSwitchChat[]
    panes: readonly ManualSwitchPaneEntry[]
    terminal: AutomaticSwitchTerminalAdapter | undefined
    isCurrent: () => boolean
    keepGuard: KeptAccountChildGuard
    deferredPanes: DeferredPaneAccountMoveTracker
    deferredChats: Map<string, DeferredManualSwitchChat>
  }
) {
  const { provider, generation, targetAccountId, terminal, isCurrent } = input
  const moved = zeroManualSwitchCounts()
  const deferred = zeroManualSwitchCounts()
  const lateBlocked: ManualAccountSwitchBlockedReason[] = []
  let limitedMoved = 0
  await runBounded(input.chats, 8, isCurrent, async (c) => {
    input.keepGuard.release(c.sessionId)
    if (c.isAlreadyLimited && input.recoverAlreadyLimitedChat) {
      const recovered = await input.recoverAlreadyLimitedChat(c.sessionId).catch(() => false)
      if (isCurrent() && recovered) {
        bump(moved, 'chats', c.isWorker)
        limitedMoved += 1
      }
      return
    }
    const o = await input.releaseChatOffAccount(c.sessionId, isCurrent)
    if (isCurrent() && o === 'released') {
      bump(moved, 'chats', c.isWorker)
      if (c.isAlreadyLimited) {
        limitedMoved += 1
      }
    } else if (isCurrent() && o === 'deferred') {
      input.deferredChats.set(c.sessionId, {
        provider,
        generation,
        fence: c.fence,
        target: targetAccountId
      })
      bump(deferred, 'chats', c.isWorker)
    }
  })
  if (terminal) {
    await runBounded(input.panes, 4, isCurrent, async ({ pane, isWorker, isAlreadyLimited }) => {
      const o = await moveSingleAgentPane(input.paneMoveDeps, {
        provider,
        terminal,
        pane,
        targetAccount: targetAccountId,
        continueAfterLimit: isAlreadyLimited,
        holders: input.holders,
        stillAllowed: isCurrent
      })
      if (!isCurrent()) {
        return
      }
      if (o.status === 'moved') {
        bump(moved, 'terminals', isWorker)
        if (isAlreadyLimited) {
          limitedMoved += 1
        }
      } else if (o.status === 'deferred') {
        deferDraftManualSwitchPanes(
          input.deferredPanes,
          provider,
          generation,
          targetAccountId,
          terminal,
          [{ pane, isAlreadyLimited }]
        )
        bump(deferred, 'terminals', isWorker)
        if (o.reason === 'terminal_draft') {
          lateBlocked.push('terminal_draft')
        }
      } else if (o.status === 'blocked') {
        lateBlocked.push(o.reason)
      }
    })
  }
  return { moved, deferred, lateBlocked, limitedMoved }
}
