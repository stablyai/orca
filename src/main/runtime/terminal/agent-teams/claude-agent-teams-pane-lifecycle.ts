import type { AgentTeam, AgentTeamsTerminalApi, TeamPane } from './claude-agent-teams-types'
import type { RuntimeTerminalSplit } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { describeUnconfirmedAgentStop } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { proxyDeletionsAbsentFrom } from '../../agent-session/environment/structured-agent-launch-env'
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
    signal?: AbortSignal
  },
  adopt: (split: RuntimeTerminalSplit) => T
): Promise<T> {
  if (opts.signal?.aborted) {
    throw new Error('command aborted')
  }
  const preAllocatedHandle = api.allocateTerminalHandle()
  team.startingHandles.add(preAllocatedHandle)
  try {
    const env = paneEnv(team, opts.fakePaneId, opts.extraEnv)
    // Match exact final keys so Windows-normalized overrides survive while differently-cased inherited aliases drop.
    const extraProxyDeletions = proxyDeletionsAbsentFrom(
      opts.extraEnv,
      env,
      process.env,
      process.platform
    )
    const filteredDeletions = [
      ...(team.envToDelete ?? []).filter((key) => !Object.hasOwn(env, key)),
      ...extraProxyDeletions
    ]
    const split = await api.splitTerminal(fromHandle, {
      direction: opts.direction,
      command: opts.command,
      env,
      envToDelete: [...new Set(['TERM_PROGRAM', ...filteredDeletions])],
      activate: false,
      preAllocatedHandle
    })
    if (opts.signal?.aborted) {
      try {
        await api.closeTerminal(split.handle)
      } catch (closeError) {
        console.warn('[agent-teams] failed to close aborted split pane:', closeError)
      }
      throw new Error('command aborted')
    }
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
        api.probeTerminalSource?.(pane.handle) === 'exited')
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

/** Selects a live split source BEFORE spawning: prunes confirmed-exited non-leader panes and skips
 *  unobserved/unavailable or stop-blocked ones without losing their team membership. Never retries
 *  a split after `splitTerminal` has been called, so a launched command cannot execute twice. */
function resolveLiveSplitTarget(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  initialTarget: SplitTarget,
  opts: { excludePaneId?: string; leaderFallbackDirection: 'horizontal' | 'vertical' }
): SplitTarget {
  const skipped = new Set<string>(opts.excludePaneId ? [opts.excludePaneId] : [])
  let current = initialTarget
  const maxSteps = team.paneOrder.length + 1
  for (let step = 0; step < maxSteps; step += 1) {
    if (current.pane.fakePaneId === team.leaderPane) {
      return current
    }
    const state = current.pane.respawnBlockedReason
      ? 'unavailable'
      : (api.probeTerminalSource?.(current.pane.handle) ?? 'live')
    if (state === 'live') {
      return current
    }
    if (state === 'exited') {
      removeTeamPane(team, current.pane.fakePaneId)
    } else {
      skipped.add(current.pane.fakePaneId)
    }
    const fallback = findFallbackTeammatePane(team, skipped)
    current = fallback
      ? { pane: fallback, direction: 'horizontal' }
      : { pane: team.panes.get(team.leaderPane)!, direction: opts.leaderFallbackDirection }
  }
  return { pane: team.panes.get(team.leaderPane)!, direction: opts.leaderFallbackDirection }
}

export async function createSplitPane(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  targetPane: TeamPane,
  opts: {
    horizontal: boolean
    command?: string
    extraEnv?: Record<string, string>
    signal?: AbortSignal
  }
): Promise<TeamPane> {
  const fakePaneId = `%${team.nextPaneNumber}`
  team.nextPaneNumber += 1
  const splitTarget = resolveLiveSplitTarget(
    team,
    api,
    resolveSplitTarget(team, targetPane, opts.horizontal),
    {
      leaderFallbackDirection:
        opts.horizontal || Boolean(team.mainVertical) ? 'vertical' : 'horizontal'
    }
  )
  const pane = await splitTeammate(
    team,
    api,
    splitTarget.pane.handle,
    {
      direction: splitTarget.direction,
      command: opts.command,
      fakePaneId,
      extraEnv: opts.extraEnv,
      signal: opts.signal
    },
    (split) => {
      const added: TeamPane = {
        fakePaneId,
        handle: split.handle,
        index: team.paneOrder.length,
        splitFromPane: splitTarget.pane.fakePaneId,
        splitDirection: splitTarget.direction
      }
      team.panes.set(fakePaneId, added)
      team.paneOrder.push(fakePaneId)
      return added
    }
  )
  updateMainVerticalAfterSplit(team, fakePaneId, splitTarget)
  return pane
}

export async function respawnTeamPane(
  team: AgentTeam,
  api: AgentTeamsTerminalApi,
  pane: TeamPane,
  opts: { command: string; extraEnv?: Record<string, string>; signal?: AbortSignal }
): Promise<void> {
  const { initialTarget, leaderFallbackDirection } = resolveRespawnTarget(team, pane)
  const closed = await closeTeammatePane(api, pane, 'respawn')
  if (!closed.ok) {
    throw new Error(closed.reason)
  }
  const splitTarget = resolveLiveSplitTarget(team, api, initialTarget, {
    excludePaneId: pane.fakePaneId,
    leaderFallbackDirection
  })
  try {
    await splitTeammate(
      team,
      api,
      splitTarget.pane.handle,
      {
        direction: splitTarget.direction,
        command: opts.command,
        fakePaneId: pane.fakePaneId,
        extraEnv: opts.extraEnv,
        signal: opts.signal
      },
      (split) => {
        pane.handle = split.handle
        pane.splitFromPane = splitTarget.pane.fakePaneId
        pane.splitDirection = splitTarget.direction
      }
    )
  } catch (error) {
    removeTeamPane(team, pane.fakePaneId)
    throw error
  }
}
