import type { AgentTeam, AgentTeamsTerminalApi, TeamPane } from './claude-agent-teams-types'
import type { RuntimeTerminalSplit } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { describeUnconfirmedAgentStop } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import {
  findFallbackTeammatePane,
  paneEnv,
  removeTeamPane,
  resolveRespawnTarget,
  resolveSplitTarget,
  updateMainVerticalAfterSplit,
  type SplitTarget
} from './claude-agent-teams-pane-layout'

function errorCode(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isSplitSourceRetryable(
  error: unknown,
  api: AgentTeamsTerminalApi,
  handle: string
): 'prune' | 'skip' | false {
  const code = errorCode(error)
  const confirmedDead = api.isTerminalLive?.(handle) === false
  if (code === 'terminal_split_source_not_found') {
    return confirmedDead ? 'prune' : 'skip'
  }
  if ((code === 'terminal_exited' || code === 'terminal_handle_stale') && confirmedDead) {
    return 'prune'
  }
  return false
}

/** Starts a teammate under a handle the team holds before its process runs, so nothing can take
 *  it for a lone agent while the split starts; `adopt` records it before that hold ends. */
export async function splitTeammate<T>(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  fromHandle: string,
  opts: {
    direction: 'horizontal' | 'vertical'
    command?: string
    fakePaneId: string
    extraEnv?: Record<string, string>
  },
  adopt: (split: RuntimeTerminalSplit) => T
): Promise<T> {
  const preAllocatedHandle = api.allocateTerminalHandle()
  team.startingHandles.add(preAllocatedHandle)
  try {
    const split = await api.splitTerminal(fromHandle, {
      direction: opts.direction,
      command: opts.command,
      env: paneEnv(team, opts.fakePaneId, opts.extraEnv),
      envToDelete: ['TERM_PROGRAM'],
      activate: false,
      preAllocatedHandle
    })
    return adopt(split)
  } finally {
    team.startingHandles.delete(preAllocatedHandle)
  }
}

/** Closes a teammate pane while keeping unconfirmed-stop refusals sticky across respawn and kill. */
export async function closeTeammatePane(
  api: AgentTeamsTerminalApi,
  pane: TeamPane,
  mode: 'respawn' | 'kill'
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (mode === 'respawn' && pane.respawnBlockedReason) {
    return { ok: false, reason: pane.respawnBlockedReason }
  }
  let close: Awaited<ReturnType<AgentTeamsTerminalApi['closeTerminal']>> | null = null
  try {
    close = await api.closeTerminal(pane.handle)
  } catch (error) {
    const code = errorCode(error)
    const confirmedGone =
      code === 'terminal_exited' ||
      (mode === 'kill' &&
        !pane.respawnBlockedReason &&
        code === 'terminal_handle_stale' &&
        api.isTerminalLive?.(pane.handle) === false)
    if (!confirmedGone) {
      throw error
    }
  }
  if (close && !close.ptyKilled) {
    pane.respawnBlockedReason = describeUnconfirmedAgentStop(close)
    return { ok: false, reason: pane.respawnBlockedReason }
  }
  pane.respawnBlockedReason = undefined
  return { ok: true }
}

/** Skips/prunes dead non-leader split sources without ever retrying a live source on child exit. */
export async function splitTeammateWithFallback<T>(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  initialTarget: SplitTarget,
  opts: {
    command?: string
    fakePaneId: string
    extraEnv?: Record<string, string>
    excludePaneId?: string
    leaderFallbackDirection: 'horizontal' | 'vertical'
  },
  adopt: (split: RuntimeTerminalSplit, usedTarget: SplitTarget) => T
): Promise<{ result: T; usedTarget: SplitTarget }> {
  const skipped = new Set<string>(opts.excludePaneId ? [opts.excludePaneId] : [])
  const nextTarget = (): SplitTarget => {
    const fallback = findFallbackTeammatePane(team, skipped)
    return fallback
      ? { pane: fallback, direction: 'horizontal' }
      : { pane: team.panes.get(team.leaderPane)!, direction: opts.leaderFallbackDirection }
  }
  const retireOrSkip = (pane: TeamPane): void => {
    if (pane.respawnBlockedReason) {
      skipped.add(pane.fakePaneId)
    } else {
      removeTeamPane(team, pane.fakePaneId)
    }
  }

  let current = initialTarget
  const maxAttempts = team.paneOrder.length + 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    while (
      current.pane.fakePaneId !== team.leaderPane &&
      (Boolean(current.pane.respawnBlockedReason) ||
        api.isTerminalLive?.(current.pane.handle) === false)
    ) {
      retireOrSkip(current.pane)
      current = nextTarget()
    }
    try {
      const result = await splitTeammate(
        team,
        api,
        current.pane.handle,
        {
          direction: current.direction,
          command: opts.command,
          fakePaneId: opts.fakePaneId,
          extraEnv: opts.extraEnv
        },
        (split) => adopt(split, current)
      )
      return { result, usedTarget: current }
    } catch (error) {
      const action =
        current.pane.fakePaneId === team.leaderPane
          ? false
          : isSplitSourceRetryable(error, api, current.pane.handle)
      if (!action) {
        throw error
      }
      if (action === 'prune') {
        retireOrSkip(current.pane)
      } else {
        skipped.add(current.pane.fakePaneId)
      }
      current = nextTarget()
    }
  }
  throw new Error('terminal_split_source_not_found')
}

export async function createSplitPane(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  targetPane: TeamPane,
  opts: { horizontal: boolean; command?: string; extraEnv?: Record<string, string> }
): Promise<TeamPane> {
  const fakePaneId = `%${team.nextPaneNumber}`
  team.nextPaneNumber += 1
  const splitTarget = resolveSplitTarget(team, targetPane, opts.horizontal)
  const { result: pane, usedTarget } = await splitTeammateWithFallback(
    team,
    api,
    splitTarget,
    {
      command: opts.command,
      fakePaneId,
      extraEnv: opts.extraEnv,
      leaderFallbackDirection:
        opts.horizontal || Boolean(team.mainVertical) ? 'vertical' : 'horizontal'
    },
    (split, actualTarget) => {
      const added: TeamPane = {
        fakePaneId,
        handle: split.handle,
        index: team.paneOrder.length,
        splitFromPane: actualTarget.pane.fakePaneId,
        splitDirection: actualTarget.direction
      }
      team.panes.set(fakePaneId, added)
      team.paneOrder.push(fakePaneId)
      return added
    }
  )
  updateMainVerticalAfterSplit(team, fakePaneId, usedTarget)
  return pane
}

export async function respawnTeamPane(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  pane: TeamPane,
  opts: { command: string; extraEnv?: Record<string, string> }
): Promise<void> {
  const { initialTarget, leaderFallbackDirection } = resolveRespawnTarget(team, pane)
  const closed = await closeTeammatePane(api, pane, 'respawn')
  if (!closed.ok) {
    throw new Error(closed.reason)
  }
  try {
    await splitTeammateWithFallback(
      team,
      api,
      initialTarget,
      {
        command: opts.command,
        fakePaneId: pane.fakePaneId,
        extraEnv: opts.extraEnv,
        excludePaneId: pane.fakePaneId,
        leaderFallbackDirection
      },
      (split, actualTarget) => {
        pane.handle = split.handle
        pane.splitFromPane = actualTarget.pane.fakePaneId
        pane.splitDirection = actualTarget.direction
      }
    )
  } catch (error) {
    removeTeamPane(team, pane.fakePaneId)
    throw error
  }
}
