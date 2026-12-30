import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  collectLeafPtyIds,
  collectTabPtyIds
} from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { guardRunningTerminalClose } from '@/components/terminal/tab-lifecycle/running-terminal-close-guard'
import { closeTerminalSplitPane } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import {
  captureTerminalSurfaceIdentity,
  isRetainedTerminalSurfaceIdentity
} from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RuntimeTerminalClose } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { errorMessage } from '#shared/errors/error-message'
import {
  classifyTerminalProcessInspectionFailure,
  isClientOnlyUnverifiableInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { CliChatResumeSource } from './cli-chat-resume-source'

export type CliChatResumeCloseHooks = {
  /** The host answered for every pane; what follows waits on the user or on the exits. */
  prepared: () => void
  /** Reads the terminal once more and holds it for this attempt; null when it stays open. Without
   *  it, the close stands on what was typed when it began. */
  claim?: (claimId: string) => Promise<{ typed: number | undefined } | null>
  closing: () => void
  /** The host kept the terminal after all, so it runs on, or is claimed anew. */
  reopened: () => void
  /** Final close scope once decided: true if only a split leaf closed, false if the whole tab closed. */
  onCloseScope?: (split: boolean) => void
  /** The user agreed to close, but the terminal changed first, so it stays open; the run
   *  decides whether it, or a newer continuation of the tab, answers. */
  refused: () => void
}

/** The panes the close takes, as the host names them. */
export function cliChatResumeClosingPaneKeys(
  state: AppState,
  source: CliChatResumeSource
): string[] {
  return closingLeaves(state, source).map((leaf) => toHostSessionPaneKey(`${source.tabId}:${leaf}`))
}

/** Continuing from a split closes only its own pane. */
function isCliChatResumeSplit(state: AppState, source: CliChatResumeSource): boolean {
  const root = state.terminalLayoutsByTabId[source.tabId]?.root
  return !!root && collectLayoutLeafIdsInOrder(root).length > 1
}

function closingPtyIds(state: AppState, source: CliChatResumeSource): string[] {
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  return isCliChatResumeSplit(state, source)
    ? collectLeafPtyIds(state, source.tabId, leafId)
    : collectTabPtyIds(state, source.tabId)
}

function closingLeaves(state: AppState, source: CliChatResumeSource): string[] {
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  return isCliChatResumeSplit(state, source)
    ? [leafId]
    : [...new Set([leafId, ...Object.keys(bindings).filter((leaf) => bindings[leaf])])]
}

type ResumeCloseScope = {
  source: CliChatResumeSource
  leafId: string
  sourcePtyIds: readonly string[]
  ptyIds: readonly string[]
  leaves: readonly string[]
  originals: readonly ReturnType<typeof captureTerminalSurfaceIdentity>[]
}

function validateResumeCloseScope(
  current: AppState,
  { source, leafId, sourcePtyIds, ptyIds, leaves, originals }: ResumeCloseScope
): { ok: boolean; split: boolean } {
  const split = isCliChatResumeSplit(current, source)
  const expectedPtyIds = split ? sourcePtyIds : ptyIds
  const expectedLeaves = split ? [leafId] : leaves
  const currentPtyIds = closingPtyIds(current, source)
  const currentLeaves = closingLeaves(current, source)
  const ok =
    currentPtyIds.length === expectedPtyIds.length &&
    currentPtyIds.every((id) => expectedPtyIds.includes(id)) &&
    currentLeaves.length === expectedLeaves.length &&
    currentLeaves.every((leaf) => expectedLeaves.includes(leaf)) &&
    expectedLeaves.every((leaf) => {
      const original = originals.find((entry) => entry?.leafId === leaf)
      if (!original) {
        return false
      }
      const next = captureTerminalSurfaceIdentity(
        current,
        source.workspaceId,
        source.tabId,
        original.leafId
      )
      return !!next && isRetainedTerminalSurfaceIdentity(original, next)
    })
  return { ok, split }
}

function closeResumeTerminalSurface(
  source: CliChatResumeSource,
  leafId: string,
  split: boolean
): void {
  if (split) {
    closeTerminalSplitPane({
      paneKey: source.paneKey,
      worktreeId: source.workspaceId,
      tabId: source.tabId,
      leafId
    })
    return
  }
  closeTerminalTab(source.tabId, {
    reason: 'user',
    force: true,
    skipRunningProcessConfirm: true,
    // The chat opens in this worktree, so emptying it must not leave it.
    preserveWorktreeSelection: true
  })
}

const MAX_STOP_REFUSAL_RETRIES = 3

type UncertainStopState = 'live' | 'gone' | 'replaced' | 'unknown'

const RECONCILE_PROBE_TIMEOUT_MS = 5_000

function isTerminalGoneError(error: unknown): boolean {
  const message = errorMessage(error)
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code ?? '') : ''
  // Lost contact / disconnected PTY cannot prove the process exited.
  if (code === 'no_connected_pty' || message.includes('no_connected_pty')) {
    return false
  }
  return (
    code === 'terminal_not_found' ||
    message.includes('terminal_not_found') ||
    classifyTerminalProcessInspectionFailure(error) === 'terminal_gone'
  )
}

async function resolveResumeTerminals(
  target: RuntimeClientTarget,
  source: CliChatResumeSource,
  leaves: readonly string[],
  originals: readonly ReturnType<typeof captureTerminalSurfaceIdentity>[],
  isCurrent: () => boolean,
  signal: AbortSignal
) {
  return Promise.all(
    leaves.map(async (leaf) => {
      const { terminal } = await callRuntimeRpc(
        target,
        'terminal.resolvePane',
        {
          paneKey: toHostSessionPaneKey(`${source.tabId}:${leaf}`),
          worktreeId: source.workspaceId
        },
        { signal }
      )
      const original = originals.find((entry) => entry?.leafId === leaf)
      if (
        !terminal.ptyId ||
        !terminal.incarnationId ||
        !isCurrent() ||
        (original?.incarnationId && original.incarnationId !== terminal.incarnationId)
      ) {
        throw new Error('terminal unavailable')
      }
      return terminal
    })
  )
}

function waitForResumeTerminalsExit(
  target: RuntimeClientTarget,
  closingTerminals: readonly { handle: string }[],
  signal: AbortSignal
) {
  // Skip the already-checked compatibility await so every handle's wait is sent before close.
  // Any settled wait proceeds: the create's own writer check refuses a terminal still holding it.
  return Promise.allSettled(
    closingTerminals.map((terminal) =>
      callRuntimeRpc(
        target,
        'terminal.wait',
        {
          terminal: terminal.handle,
          for: 'exit',
          // Outlasts the host's explicit-close stop, so a slow stop isn't read as running.
          timeoutMs: 30_000
        },
        { signal, timeoutMs: 31_000, skipCompatibilityCheck: true }
      )
    )
  )
}

/** Reconciles the exact source incarnation after an uncertain stop so neither a dead terminal nor an unreachable host drops the replacement chat. */
async function reconcileUncertainTerminalStop(
  target: RuntimeClientTarget,
  source: CliChatResumeSource,
  leafId: string,
  expected: { handle: string; ptyId: string; incarnationId: string }
): Promise<UncertainStopState> {
  try {
    const { terminal } = await callRuntimeRpc(
      target,
      'terminal.resolvePane',
      {
        paneKey: toHostSessionPaneKey(`${source.tabId}:${leafId}`),
        worktreeId: source.workspaceId
      },
      { timeoutMs: RECONCILE_PROBE_TIMEOUT_MS }
    )
    // Lost contact, absent PTY, or missing incarnation cannot prove exit; keep both surfaces.
    if (terminal.connected !== true || !terminal.ptyId || !terminal.incarnationId) {
      return 'unknown'
    }
    if (terminal.ptyId !== expected.ptyId || terminal.incarnationId !== expected.incarnationId) {
      return 'replaced'
    }
  } catch (error) {
    return isTerminalGoneError(error) ? 'gone' : 'unknown'
  }
  try {
    const { process } = await callRuntimeRpc(
      target,
      'terminal.inspectProcess',
      { terminal: expected.handle, expectedIncarnationId: expected.incarnationId },
      { timeoutMs: RECONCILE_PROBE_TIMEOUT_MS }
    )
    if (
      !process ||
      isClientOnlyUnverifiableInspection(process) ||
      process.childProcessEvidence === 'unverifiable' ||
      (process.foregroundObservation &&
        (process.foregroundObservation.verdict !== 'observed' ||
          process.foregroundObservation.ptyIncarnationId !== expected.incarnationId))
    ) {
      return 'unknown'
    }
    return 'live'
  } catch (error) {
    return isTerminalGoneError(error) ? 'gone' : 'unknown'
  }
}

function openResumeWholeTabClose(
  tabId: string,
  consentedPtyId: string | undefined,
  skipRunningProcessConfirm: boolean,
  onCancel: () => void,
  beforeClose: () => boolean
): void {
  closeTerminalTab(tabId, {
    reason: 'user',
    // Continuing is the user's consent to stop this pane's agent, so only other panes' work asks.
    ...(skipRunningProcessConfirm
      ? { skipRunningProcessConfirm: true }
      : consentedPtyId
        ? { consentedPtyId }
        : {}),
    preserveWorktreeSelection: true,
    onCancel,
    beforeClose
  })
}

/** True only when the host confirmed the terminal stopped for this attempt. */
async function stopOnHost(
  target: RuntimeClientTarget,
  params: RpcSendParams<'terminal.close'>,
  ptyIds: readonly string[],
  onReply?: (close: RuntimeTerminalClose) => void
): Promise<boolean> {
  const { suppressPtyExit, consumeSuppressedPtyExit } = useAppStore.getState()
  let stopped = false
  // The exit is this close's own, so the pane must not close itself on it.
  ptyIds.forEach(suppressPtyExit)
  try {
    const { close } = await callRuntimeRpc(target, 'terminal.close', params)
    stopped = close.ptyKilled === true && !close.refused
    onReply?.(close)
    return stopped
  } finally {
    if (!stopped) {
      ptyIds.forEach(consumeSuppressedPtyExit)
    }
  }
}

export async function closeCliChatResumeTerminal(
  source: CliChatResumeSource,
  isCurrent: () => boolean,
  hooks: CliChatResumeCloseHooks,
  signal: AbortSignal,
  /** False when the pane runs a job other than the agent, so the running-process prompt asks. */
  consents = true
): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(source.executionHostId)
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const state = useAppStore.getState()
  const sourcePtyIds = collectLeafPtyIds(state, source.tabId, leafId)
  const ptyIds = closingPtyIds(state, source)
  const bindings = state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId ?? {}
  const leaves = closingLeaves(state, source)
  const originals = leaves.map((leaf) =>
    captureTerminalSurfaceIdentity(state, source.workspaceId, source.tabId, leaf)
  )
  if (
    !target ||
    originals.some((original) => !original) ||
    ptyIds.some((id) => !Object.values(bindings).includes(id))
  ) {
    throw new Error('terminal unavailable')
  }
  const terminals = await resolveResumeTerminals(
    target,
    source,
    leaves,
    originals,
    isCurrent,
    signal
  )
  const { handle, incarnationId } = terminals[0]
  const claimId = createNonSecureContextUuid()
  const askHost = async (typed?: number | null) => {
    const params = { terminal: handle, limit: 1, closing: { id: claimId, typed } }
    const until = typed === null ? {} : { signal }
    return (await callRuntimeRpc(target, 'terminal.read', params, until)).terminal.closing
  }
  // How often anyone typed when the user chose this; an older host doesn't count.
  const typedAtStart = hooks.claim ? undefined : (await askHost())?.typed
  const claimOnHost = async (): Promise<{ typed: number | undefined } | null> =>
    typedAtStart === undefined || (await askHost(typedAtStart))?.claimed
      ? { typed: typedAtStart }
      : null
  hooks.prepared()
  return await new Promise<boolean>((resolve, reject) => {
    let [started, settling] = [false, false]
    let stopRetries = 0
    const cancel = () => {
      if (started) {
        return
      }
      signal.removeEventListener('abort', cancel)
      resolve(false)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const scope: ResumeCloseScope = { source, leafId, sourcePtyIds, ptyIds, leaves, originals }
    const validateScope = (current: AppState): { ok: boolean; split: boolean } => {
      const checked = validateResumeCloseScope(current, scope)
      return { ok: !started && !signal.aborted && isCurrent() && checked.ok, split: checked.split }
    }
    const stillStands = (): boolean => {
      const { ok } = validateScope(useAppStore.getState())
      if (!ok && !started) {
        hooks.refused()
      }
      return ok
    }
    const finishAfterExit = (splitNow: boolean): void => {
      const closingTerminals = splitNow
        ? terminals.filter((_, index) => leaves[index] === leafId)
        : terminals
      void waitForResumeTerminalsExit(target, closingTerminals, signal).then(() =>
        resolve(!signal.aborted)
      )
    }
    /** The host stops the terminal before its pane goes, so whatever it refuses is still on screen. */
    const closeClaimed = async (): Promise<void> => {
      const claim = await (hooks.claim ?? claimOnHost)(claimId)
      if (!claim && !hooks.claim) {
        hooks.refused()
      }
      const checked = validateScope(useAppStore.getState())
      if (!claim || !checked.ok) {
        if (claim && !started) {
          hooks.refused()
        }
        void askHost(null).catch(() => {})
        cancel()
        return
      }
      hooks.prepared()
      const { typed } = claim
      started = true
      signal.removeEventListener('abort', cancel)
      hooks.closing()
      const result = await attemptClaimedStop(
        target,
        source,
        leafId,
        { handle, ptyId: terminals[0].ptyId!, incarnationId: incarnationId! },
        claimId,
        typed,
        checked.split ? sourcePtyIds : ptyIds
      )
      if (result.kind === 'live') {
        started = false
        hooks.reopened()
        if (result.refused && hooks.claim && stopRetries < MAX_STOP_REFUSAL_RETRIES) {
          stopRetries += 1
          return closeClaimed()
        }
        if (result.error !== undefined) {
          throw result.error
        }
        hooks.refused()
        cancel()
        return
      }
      if (result.kind === 'stopped') {
        const splitAtClose = isCliChatResumeSplit(useAppStore.getState(), source)
        hooks.onCloseScope?.(splitAtClose)
        finishAfterExit(splitAtClose)
        closeResumeTerminalSurface(source, leafId, splitAtClose)
        return
      }
      const after = validateResumeCloseScope(useAppStore.getState(), scope)
      hooks.onCloseScope?.(result.kind === 'replaced' || after.split)
      finishAfterExit(after.split)
      if (result.kind === 'gone' && after.ok) {
        closeResumeTerminalSurface(source, leafId, after.split)
      }
    }
    // The pane goes only once the host agreed, so every confirmed close ends here first.
    const beforeClose = (): boolean => {
      if (!settling && stillStands()) {
        settling = true
        void closeClaimed().catch(reject)
      }
      return false
    }
    const onCancel = (): void => (settling ? undefined : cancel())
    const { workspaceId: worktreeId, tabId } = source
    const closeWholeTab = (skipRunningProcessConfirm: boolean): void =>
      openResumeWholeTabClose(
        tabId,
        consents ? bindings[leafId] : undefined,
        skipRunningProcessConfirm,
        onCancel,
        beforeClose
      )
    if (!isCliChatResumeSplit(useAppStore.getState(), source)) {
      closeWholeTab(false)
      return
    }
    const closePane = (): void => {
      const checked = validateScope(useAppStore.getState())
      if (!checked.ok) {
        if (!started) {
          hooks.refused()
        }
        onCancel()
        return
      }
      if (!checked.split) {
        closeWholeTab(true)
        return
      }
      beforeClose()
      onCancel()
    }
    if (consents) {
      closePane()
    } else {
      guardRunningTerminalClose({
        terminalTabId: tabId,
        leafId,
        worktreeId,
        onClose: closePane,
        onCancel
      })
    }
  })
}

type ClaimedStopAttempt =
  | { kind: 'stopped' }
  | { kind: 'live'; refused: boolean; error?: unknown }
  | { kind: 'gone' | 'replaced' }

async function attemptClaimedStop(
  target: RuntimeClientTarget,
  source: CliChatResumeSource,
  leafId: string,
  expected: { handle: string; ptyId: string; incarnationId: string },
  claimId: string,
  typed: number | undefined,
  ptyIds: readonly string[]
): Promise<ClaimedStopAttempt> {
  if (typed === undefined) {
    return { kind: 'stopped' }
  }
  let reply: RuntimeTerminalClose | undefined
  let stopError: unknown
  try {
    const params = {
      terminal: expected.handle,
      expectedIncarnationId: expected.incarnationId,
      closing: { id: claimId, typed }
    }
    if (await stopOnHost(target, params, ptyIds, (close) => void (reply = close))) {
      return { kind: 'stopped' }
    }
  } catch (error) {
    stopError = error
  }
  if (stopError === undefined && (reply?.refused === true || reply?.ptyStopVerdict === 'live')) {
    return { kind: 'live', refused: reply.refused === true }
  }
  const outcome = await reconcileUncertainTerminalStop(target, source, leafId, expected)
  if (outcome === 'live') {
    return { kind: 'live', refused: false, error: stopError }
  }
  if (outcome === 'gone' || outcome === 'replaced') {
    return { kind: outcome }
  }
  throw stopError ?? new Error(reply?.ptyStopReason ?? 'terminal stop unconfirmed')
}
