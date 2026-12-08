import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import {
  getOptionalWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrchestrationPartyLocationResult } from '../../shared/orchestration/orchestration-caller-status'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES } from '../../shared/orchestration/orchestration-session-caller-codes'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../shared/worktree/id'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'

type WorktreeSleepAfterCallerTurn =
  | { kind: 'chat'; sessionId: string }
  | { kind: 'terminal'; terminalHandle?: string; paneKey?: string }
  | { kind: 'immediate'; sessionId?: string }

type WorktreeSleepResult = {
  worktreeId: string
  scheduled?: 'after_turn' | 'immediate'
  chatFailed?: boolean
  vmSuspendFailure?: string
}

const NO_TERMINAL_CODES = new Set([
  'terminal_handle_stale',
  'terminal_gone',
  'terminal_not_found',
  'terminal_unsupported_for_agent_session'
])

const NO_PANE_CODES = new Set([...NO_TERMINAL_CODES, 'method_not_found'])

const NO_CHAT_CODES = new Set<string>([
  'method_not_found',
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES.unknown,
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES.notLive
])

function hasErrorCode(error: unknown, codes: ReadonlySet<string>): boolean {
  return error instanceof RuntimeClientError && (codes.has(error.code) || codes.has(error.message))
}

function isSameWorkspace(
  caller: { worktreeId: string; executionHostId?: ExecutionHostId },
  target: { id: string; hostId?: ExecutionHostId | null }
): boolean {
  const hostsDiffer =
    caller.executionHostId !== undefined &&
    target.hostId != null &&
    caller.executionHostId !== target.hostId
  return worktreeIdsEqual(caller.worktreeId, target.id) && !hostsDiffer
}

type ResolvedCallerWorkspace = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  afterCallerTurn: WorktreeSleepAfterCallerTurn
}

function toExactWorkspaceSelector(worktreeId: string): string {
  if (worktreeId.startsWith('id:') || worktreeId.startsWith('folder:')) {
    return worktreeId
  }
  return worktreeId.includes('::') ? `id:${worktreeId}` : `folder:${worktreeId}`
}

async function resolveCallerWorkspace(
  client: RuntimeClient,
  immediate: boolean,
  env: NodeJS.ProcessEnv = process.env
): Promise<ResolvedCallerWorkspace | undefined> {
  if (
    client.isRemote ||
    (client.userDataPath && isLaunchedByAnotherRuntime(env, client.userDataPath))
  ) {
    return undefined
  }
  const sessionId = createChatCallerEvidence(env)?.agentSessionId
  if (sessionId) {
    try {
      const address = `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
      const { location } = (
        await client.call<OrchestrationPartyLocationResult>('orchestration.partyLocation', {
          address
        })
      ).result
      if (location?.kind === 'chat' && location.worktreeId) {
        return {
          worktreeId: location.worktreeId,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          afterCallerTurn: immediate
            ? { kind: 'immediate', sessionId }
            : { kind: 'chat', sessionId }
        }
      }
    } catch (error) {
      if (!hasErrorCode(error, NO_CHAT_CODES)) {
        throw error
      }
    }
  }
  const handle = env.ORCA_TERMINAL_HANDLE?.trim()
  const envPaneKey = (env.ORCA_PANE_KEY || env[ORCA_SCRUB_SAFE_PANE_ENV])?.trim()
  if (handle) {
    try {
      const { terminal } = (
        await client.call<{ terminal: RuntimeTerminalShow }>('terminal.show', { terminal: handle })
      ).result
      if (terminal.worktreeId) {
        return {
          worktreeId: terminal.worktreeId,
          executionHostId: terminal.executionHostId,
          afterCallerTurn: immediate
            ? { kind: 'immediate' }
            : {
                kind: 'terminal',
                terminalHandle: handle,
                ...(envPaneKey ? { paneKey: envPaneKey } : {})
              }
        }
      }
    } catch (error) {
      if (!hasErrorCode(error, NO_TERMINAL_CODES)) {
        throw error
      }
    }
  }
  if (envPaneKey) {
    try {
      const { terminal } = (
        await client.call<{ terminal: RuntimeTerminalResolvePane }>('terminal.resolvePane', {
          paneKey: envPaneKey
        })
      ).result
      if (terminal.worktreeId && terminal.connected !== false) {
        return {
          worktreeId: terminal.worktreeId,
          executionHostId: terminal.executionHostId,
          afterCallerTurn: immediate
            ? { kind: 'immediate' }
            : {
                kind: 'terminal',
                ...(terminal.handle ? { terminalHandle: terminal.handle } : {}),
                paneKey: envPaneKey
              }
        }
      }
    } catch (error) {
      if (!hasErrorCode(error, NO_PANE_CODES)) {
        throw error
      }
    }
  }
  return undefined
}

function formatWorktreeSleep(result: WorktreeSleepResult): string {
  if (result.scheduled === 'after_turn') {
    return `Scheduled sleep for ${result.worktreeId} after your current turn finishes.`
  }
  if (result.scheduled === 'immediate') {
    return `Putting ${result.worktreeId} to sleep.`
  }
  if (result.vmSuspendFailure) {
    return `Put ${result.worktreeId} to sleep, but its VM could not be suspended: ${result.vmSuspendFailure}`
  }
  if (result.chatFailed) {
    return `Put ${result.worktreeId} to sleep, but at least one chat could not be confirmed stopped.`
  }
  return `Put ${result.worktreeId} to sleep.`
}

export const WORKTREE_SLEEP_HANDLERS: Record<string, CommandHandler> = {
  'worktree sleep': async ({ flags, client, cwd, json }) => {
    const explicit = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    if (!explicit && client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Missing required --worktree: on a paired host, pass the workspace selector to sleep.'
      )
    }
    const immediate = flags.get('now') === true
    const force = flags.get('force') === true
    const caller = !client.isRemote ? await resolveCallerWorkspace(client, immediate) : undefined
    // Fast-path: when an agent sleeps its own workspace without --worktree, use its session/terminal
    // identity directly so duplicate-cwd workspaces never hit selector_ambiguous or extra RPCs.
    const worktree =
      explicit ??
      (caller ? toExactWorkspaceSelector(caller.worktreeId) : undefined) ??
      (await resolveCurrentWorktreeSelector(cwd, client, 'worktree'))
    let afterCallerTurn: WorktreeSleepAfterCallerTurn | undefined = !explicit
      ? caller?.afterCallerTurn
      : undefined
    if (explicit && caller && !client.isRemote) {
      const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
        worktree,
        matchFolderWorkspaces: true
      })
      if (isSameWorkspace(caller, shown.result.worktree)) {
        afterCallerTurn = caller.afterCallerTurn
      }
    }
    const result = await client.call<WorktreeSleepResult>('worktree.sleep', {
      worktree,
      ...(afterCallerTurn ? { afterCallerTurn } : {}),
      ...(force ? { force: true } : {})
    })
    printResult(result, json, formatWorktreeSleep)
  }
}
