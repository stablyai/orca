import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findTerminalHandleTarget } from '@/components/terminal-pane/links/handles/terminal-handle-links'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import {
  isLocalTerminalEnvironment,
  resolveTerminalEnvironmentMatch,
  type BotTerminalReference
} from '../../../../../shared/bots/bot-terminal-references'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  RuntimeTerminalFocus,
  RuntimeTerminalShow
} from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import { revealTerminalPane } from './reveal-terminal-pane'

export type DesktopTerminalEnvironmentCandidate = {
  id: string
  name: string
  runtimeId?: string | null
}

export type DesktopTerminalTargetResolution =
  | { kind: 'targets'; environmentIds: (string | null)[] }
  | { kind: 'ambiguous' }
  | { kind: 'missing' }

/** Resolves a `terminal:` link's environment selector to candidate desktop runtime environment IDs (`null` = local). */
export function resolveDesktopTerminalEnvironmentTargets(
  environment: string | null,
  currentEnvironmentId: string | null,
  runtimeEnvironments: readonly DesktopTerminalEnvironmentCandidate[]
): DesktopTerminalTargetResolution {
  if (environment === null) {
    return { kind: 'targets', environmentIds: [currentEnvironmentId] }
  }
  if (isLocalTerminalEnvironment(environment)) {
    return {
      kind: 'targets',
      environmentIds: currentEnvironmentId !== null ? [currentEnvironmentId, null] : [null]
    }
  }
  const match = resolveTerminalEnvironmentMatch(environment, runtimeEnvironments)
  if (match.kind === 'matched') {
    return { kind: 'targets', environmentIds: [match.item.id] }
  }
  return { kind: match.kind }
}

/** Converts a paired server's raw tab ID into the prefixed mirror ID the desktop store holds. */
export function toDesktopWindowTabId(tabId: string, environmentId: string | null): string {
  return environmentId && !isWebTerminalSurfaceTabId(tabId)
    ? toWebTerminalSurfaceTabId(tabId)
    : tabId
}

/** Reveals a terminal pane on the local host or a paired server, loading the server's catalog once if needed. */
export async function revealTerminalOnDesktopHost(args: {
  environmentId: string | null
  worktreeId: string
  tabId: string
  leafId: string | null
}): Promise<boolean> {
  const executionHostId = args.environmentId
    ? toRuntimeExecutionHostId(args.environmentId)
    : LOCAL_EXECUTION_HOST_ID
  const reveal = (): boolean =>
    revealTerminalPane({
      worktreeId: args.worktreeId,
      tabId: toDesktopWindowTabId(args.tabId, args.environmentId),
      leafId: args.leafId,
      executionHostId
    })
  if (reveal()) {
    return true
  }
  if (!args.environmentId) {
    return false
  }
  try {
    await useAppStore.getState().fetchRuntimeEnvironmentRepos(args.environmentId)
    return reveal()
  } catch {
    return false
  }
}

async function openHandleOnDesktopEnvironment(
  handle: string,
  environmentId: string | null
): Promise<boolean> {
  const localMatch = findTerminalHandleTarget(handle, useAppStore.getState(), environmentId)
  if (localMatch) {
    return await revealTerminalOnDesktopHost({
      environmentId,
      worktreeId: localMatch.worktreeId,
      tabId: localMatch.tabId,
      leafId: localMatch.leafId
    })
  }
  if (environmentId === null) {
    try {
      const response = await callRuntimeRpc<{ focus: RuntimeTerminalFocus }>(
        { kind: 'local' },
        'terminal.focus',
        { terminal: handle, navigation: 'host' }
      )
      return response.focus.navigated === true
    } catch {
      return false
    }
  }
  try {
    const response = await callRuntimeRpc<{ terminal: RuntimeTerminalShow }>(
      { kind: 'environment', environmentId },
      'terminal.show',
      { terminal: handle }
    )
    return await revealTerminalOnDesktopHost({
      environmentId,
      worktreeId: response.terminal.worktreeId,
      tabId: response.terminal.tabId,
      leafId: response.terminal.leafId ?? null
    })
  } catch {
    return false
  }
}

/** Opens a `[label](terminal:...)` link from Bot Chat or a Bot Item on desktop. */
export async function openDesktopTerminalLink(
  reference: BotTerminalReference,
  currentEnvironmentId: string | null
): Promise<boolean> {
  let environments: readonly DesktopTerminalEnvironmentCandidate[] =
    useAppStore.getState().runtimeEnvironments ?? []
  if (environments.length === 0 && reference.environment !== null) {
    environments = (await window.api.runtimeEnvironments?.list?.().catch(() => [])) ?? []
  }
  const resolution = resolveDesktopTerminalEnvironmentTargets(
    reference.environment,
    currentEnvironmentId,
    environments
  )
  if (resolution.kind === 'ambiguous') {
    toast.info(
      translate(
        'bots.terminalLink.ambiguousEnvironment',
        'Multiple paired servers match "{{environment}}".',
        { environment: reference.environment ?? '' }
      )
    )
    return false
  }
  if (resolution.kind === 'missing') {
    // Allow a link naming this computer's own hostname to resolve locally if the terminal is here.
    if (await openHandleOnDesktopEnvironment(reference.handle, null)) {
      return true
    }
    toast.info(
      translate(
        'bots.terminalLink.unknownEnvironment',
        'Server "{{environment}}" is not paired on this computer.',
        { environment: reference.environment ?? '' }
      )
    )
    return false
  }
  for (const environmentId of resolution.environmentIds) {
    if (await openHandleOnDesktopEnvironment(reference.handle, environmentId)) {
      return true
    }
  }
  toast.info(
    translate(
      'bots.terminalLink.unavailable',
      'Terminal is no longer running or its host is unreachable.'
    )
  )
  return false
}
