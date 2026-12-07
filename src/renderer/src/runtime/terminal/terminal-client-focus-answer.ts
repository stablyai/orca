import { findTerminalHandleTarget } from '@/components/terminal-pane/links/handles/terminal-handle-links'
import { revealTerminalOnDesktopHost } from '@/lib/workspace/activation/open-terminal-link'
import { useAppStore } from '@/store/index'
import { resolveTerminalEnvironmentMatch } from '../../../../shared/bots/bot-terminal-references'
import type { TerminalClientFocusTarget } from '../../../../shared/terminal/client-focus/terminal-client-focus-protocol'
import { getRuntimeEnvironmentRevision } from '../rpc/environment-revisions/runtime-environment-revision'

/** Resolves which desktop execution host holds a `terminalFocusRequested` target (`null` = local). */
export function resolveDesktopClientFocusEnvironmentId(
  originEnvironmentId: string,
  target: Pick<TerminalClientFocusTarget, 'targetRuntimeId' | 'environmentId' | 'environmentName'>,
  runtimeEnvironments: readonly { id: string; name: string; runtimeId?: string | null }[],
  localRuntimeId: string | null = null
): string | null | undefined {
  const hasRemoteTarget = Boolean(
    target.targetRuntimeId || target.environmentId || target.environmentName
  )
  if (!hasRemoteTarget) {
    return originEnvironmentId
  }
  if (target.targetRuntimeId && localRuntimeId && target.targetRuntimeId === localRuntimeId) {
    return null
  }
  for (const selector of [target.targetRuntimeId, target.environmentId, target.environmentName]) {
    if (!selector) {
      continue
    }
    const match = resolveTerminalEnvironmentMatch(selector, runtimeEnvironments)
    if (match.kind === 'matched') {
      return match.item.id
    }
  }
  return undefined
}

/** Focuses a terminal requested by a paired server (`orca terminal switch --on-client`) and reports whether the window navigated. */
export async function answerTerminalClientFocusRequest(
  originEnvironmentId: string,
  requestId: string,
  target: TerminalClientFocusTarget
): Promise<void> {
  const expectedPairingRevision = getRuntimeEnvironmentRevision(originEnvironmentId)
  const navigated = await focusRequestedTerminal(originEnvironmentId, target)
  try {
    await window.api.runtimeEnvironments.call({
      selector: originEnvironmentId,
      method: 'terminal.clientFocus.result',
      params: { requestId, navigated },
      expectedEnvironmentPairingRevision: expectedPairingRevision,
      timeoutMs: 10_000
    })
  } catch (error) {
    // The server stops waiting on its own deadline.
    console.warn('[terminal-client-focus] failed to answer', originEnvironmentId, error)
  }
}

async function focusRequestedTerminal(
  originEnvironmentId: string,
  target: TerminalClientFocusTarget
): Promise<boolean> {
  try {
    let environments = useAppStore.getState().runtimeEnvironments ?? []
    if (
      environments.length === 0 &&
      (target.targetRuntimeId || target.environmentId || target.environmentName)
    ) {
      environments = (await window.api.runtimeEnvironments?.list?.().catch(() => [])) ?? []
    }
    const localRuntimeId = target.targetRuntimeId
      ? ((await window.api.runtime?.getStatus?.().catch(() => null))?.runtimeId ?? null)
      : null
    const resolvedEnvId = resolveDesktopClientFocusEnvironmentId(
      originEnvironmentId,
      target,
      environments,
      localRuntimeId
    )
    if (resolvedEnvId === undefined) {
      return false
    }
    const revealed = await revealTerminalOnDesktopHost({
      environmentId: resolvedEnvId,
      worktreeId: target.worktreeId,
      tabId: target.tabId,
      leafId: target.leafId ?? null
    })
    if (revealed) {
      return true
    }
    if (target.handle) {
      const matched = findTerminalHandleTarget(target.handle, useAppStore.getState(), resolvedEnvId)
      if (matched) {
        return await revealTerminalOnDesktopHost({
          environmentId: resolvedEnvId,
          worktreeId: matched.worktreeId,
          tabId: matched.tabId,
          leafId: matched.leafId
        })
      }
    }
    return false
  } catch (error) {
    console.warn('[terminal-client-focus] focus failed', originEnvironmentId, error)
    return false
  }
}
