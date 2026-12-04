// Reconcile a Swarm child's state with the subagent record Antigravity writes on manage_subagents kill.

import { readAntigravitySubagentKilled } from './antigravity-brain-paths'
import { isTerminalChildState } from './antigravity-child-state'
import type { DirectiveApplyContext } from './antigravity-child-directive-handler'
import type { SwarmMemberSnapshot } from './antigravity-swarm-members'

export async function applySubagentKilledStates(
  ctx: DirectiveApplyContext,
  members: readonly SwarmMemberSnapshot[]
): Promise<SwarmMemberSnapshot[]> {
  return Promise.all(
    members.map(async (member) =>
      isTerminalChildState(member.state) ||
      !(await readAntigravitySubagentKilled(ctx.brainDir, ctx.providerSessionId, member.id))
        ? member
        : { ...member, state: 'stopped' as const }
    )
  )
}

// kill_all marks subagents/<id>.json killed without touching members.json, so this runs every tick.
export async function stopKilledSwarmChildren(ctx: DirectiveApplyContext): Promise<void> {
  for (const child of ctx.roster.values()) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    if (child.kind !== 'swarm' || isTerminalChildState(child.state)) {
      continue
    }
    if (!(await readAntigravitySubagentKilled(ctx.brainDir, ctx.providerSessionId, child.id))) {
      continue
    }
    const stopped = ctx.roster.stopSwarmChild(child.id)
    if (!stopped) {
      continue
    }
    await ctx.pollChildTranscript(stopped)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    ctx.emitStatus(stopped)
  }
}
