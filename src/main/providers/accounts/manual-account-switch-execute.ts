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
  recoverAlreadyLimitedPane?: (
    p: AutomaticAccountSwitchProvider,
    t: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    target: string | null
  ) => Promise<boolean>
  onLatePaneSettled?: (paneKey: string, outcome: SinglePaneMoveOutcome) => void
}

export type DeferredManualSwitchChat = {
  provider: AutomaticAccountSwitchProvider
  generation: string
  fence: number
  target: string | null
}

export type PendingManualSwitchAsk = {
  askId: string
  provider: AutomaticAccountSwitchProvider
  generation: string
  initiatorId: string
  targetAccountId: string | null
  chats: readonly { sessionId: string; fence: number; isWorker: boolean }[]
  panes: Parameters<typeof resolveLivePendingPanes>[0]
}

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

export const zeroManualSwitchCounts = (): ManualAccountSwitchCounts => ({
  chats: 0,
  terminals: 0,
  workers: 0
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

export async function collectManualSwitchPanes(
  provider: AutomaticAccountSwitchProvider,
  targetAccountId: string | null,
  terminal: AutomaticSwitchTerminalAdapter | undefined,
  deps: {
    holders?: AutomaticPaneHolderStore
    paneMoveDeps: SinglePaneAccountMoveDeps
    isWorkerPane?: (paneKey: string) => boolean
    isLimitedPane?: (paneKey: string) => boolean
  }
) {
  const limitedPanes: AutomaticSwitchTerminalPane[] = []
  const actionablePanes: { pane: AutomaticSwitchTerminalPane; isWorker: boolean }[] = []
  const blockedReasons: ManualAccountSwitchBlockedReason[] = []
  if (!terminal) {
    return { limitedPanes, actionablePanes, blockedReasons }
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
    } else if (cls.kind !== 'skipped') {
      if (deps.isLimitedPane?.(pane.paneKey)) {
        limitedPanes.push(pane)
      } else {
        actionablePanes.push({ pane, isWorker: deps.isWorkerPane?.(pane.paneKey) === true })
      }
    }
  }
  return { limitedPanes, actionablePanes, blockedReasons }
}

export async function recoverAlreadyLimitedManualSessions(input: {
  provider: AutomaticAccountSwitchProvider
  targetAccountId: string | null
  chats: readonly { sessionId: string; isAlreadyLimited: boolean }[]
  limitedPanes: readonly AutomaticSwitchTerminalPane[]
  terminal: AutomaticSwitchTerminalAdapter | undefined
  keepGuard: KeptAccountChildGuard
  recoverChat?: (id: string) => Promise<boolean>
  recoverPane?: (
    p: AutomaticAccountSwitchProvider,
    t: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    target: string | null
  ) => Promise<boolean>
}): Promise<number> {
  let moved = 0
  for (const c of input.chats) {
    if (c.isAlreadyLimited) {
      input.keepGuard.release(c.sessionId)
      if (await input.recoverChat?.(c.sessionId).catch(() => false)) {
        moved += 1
      }
    }
  }
  if (input.terminal) {
    for (const pane of input.limitedPanes) {
      if (
        await input
          .recoverPane?.(input.provider, input.terminal, pane, input.targetAccountId)
          .catch(() => false)
      ) {
        moved += 1
      }
    }
  }
  return moved
}

export const resolveLivePendingPanes = (
  panes: readonly {
    paneKey: string
    ptyId: string
    incarnationId: string | null
    sessionId: string
    isWorker: boolean
  }[],
  terminal: AutomaticSwitchTerminalAdapter | undefined
) =>
  panes.flatMap((ref) => {
    const cur = terminal?.paneForKey?.(ref.paneKey)
    return cur?.pty.ptyId === ref.ptyId &&
      (cur.pty.incarnationId ?? null) === ref.incarnationId &&
      cur.session?.id === ref.sessionId
      ? [{ pane: cur, isWorker: ref.isWorker }]
      : []
  })

export async function executeManualSwitchMove(input: {
  provider: AutomaticAccountSwitchProvider
  generation: string
  targetAccountId: string | null
  chats: readonly { sessionId: string; fence: number; isWorker: boolean }[]
  panes: readonly { pane: AutomaticSwitchTerminalPane; isWorker: boolean }[]
  terminal: AutomaticSwitchTerminalAdapter | undefined
  isCurrent: () => boolean
  paneMoveDeps: SinglePaneAccountMoveDeps
  holders?: AutomaticPaneHolderStore
  releaseChatOffAccount: (
    id: string,
    committed: () => boolean
  ) => Promise<OutgrownAccountReleaseOutcome>
  keepGuard: KeptAccountChildGuard
  deferredPanes: DeferredPaneAccountMoveTracker
  deferredChats: Map<string, DeferredManualSwitchChat>
}) {
  const { provider, generation, targetAccountId, terminal, isCurrent } = input
  const moved = zeroManualSwitchCounts()
  const deferred = zeroManualSwitchCounts()
  const lateBlocked: ManualAccountSwitchBlockedReason[] = []
  await runBounded(input.chats, 8, isCurrent, async (c) => {
    input.keepGuard.release(c.sessionId)
    const o = await input.releaseChatOffAccount(c.sessionId, isCurrent)
    if (isCurrent() && o === 'released') {
      bump(moved, 'chats', c.isWorker)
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
    await runBounded(input.panes, 4, isCurrent, async ({ pane, isWorker }) => {
      const o = await moveSingleAgentPane(input.paneMoveDeps, {
        provider,
        terminal,
        pane,
        targetAccount: targetAccountId,
        continueAfterLimit: false,
        holders: input.holders,
        stillAllowed: isCurrent
      })
      if (!isCurrent()) {
        return
      }
      if (o.status === 'moved') {
        bump(moved, 'terminals', isWorker)
      } else if (o.status === 'deferred') {
        input.deferredPanes.defer({
          provider,
          paneKey: pane.paneKey,
          ptyId: pane.pty.ptyId,
          incarnationId: pane.pty.incarnationId ?? null,
          sessionId: pane.session!.id,
          targetAccount: targetAccountId,
          generation,
          continueAfterLimit: false,
          terminal
        })
        bump(deferred, 'terminals', isWorker)
      } else if (o.status === 'blocked') {
        lateBlocked.push(o.reason)
      }
    })
  }
  return { moved, deferred, lateBlocked }
}
