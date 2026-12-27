import type { AgentSessionAcquisition } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { acquiredAgentSessionAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { launchedAgentSessionAccount } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { checkClaudeTarget } from './claude-launch-account'

export async function checkClaudeAcquiredTarget(
  target: TargetAccount,
  record: AgentSessionRecord,
  acquired: Pick<AgentSessionAcquisition, 'launchAccount' | 'acquisitionGeneration' | 'process'>
): Promise<void> {
  const { launchAccount: proof, acquisitionGeneration: generation, process } = acquired
  const receipt = proof.kind === 'kept' ? acquiredAgentSessionAccount(record) : null
  const recipe = proof.kind === 'fresh' ? proof.accountAcquisition?.recipe : receipt?.recipe
  const observed =
    proof.kind === 'fresh'
      ? proof.accountAcquisition?.generation
      : proof.kind === 'kept'
        ? proof.accountAcquisitionGeneration
        : undefined
  const launch =
    proof.kind === 'kept'
      ? launchedAgentSessionAccount(record, {
          fence: record.lease.runtimeFence,
          launchAccount: proof
        })
      : proof.kind === 'fresh'
        ? proof
        : null
  if (
    !recipe ||
    !launch ||
    observed !== generation ||
    (proof.kind === 'kept' &&
      (!record.claudeAccount ||
        receipt?.spawnToken !== process.spawnToken ||
        receipt?.hostId !== process.hostId ||
        (recipe.route === 'managed'
          ? launch.accountId !== recipe.accountId
          : launch.accountId !== undefined))) ||
    launch.route !== recipe.route ||
    !launch.accountHome ||
    !('path' in launch.accountHome) ||
    launch.accountHome.variable !== 'CLAUDE_CONFIG_DIR' ||
    launch.accountHome.path !== recipe.home
  ) {
    throw launchAccountFencedError()
  }
  await checkClaudeTarget(target, getClaudeProfileRouter(), recipe)
}
