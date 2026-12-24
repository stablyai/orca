import os from 'node:os'
import type { Actor, EngineContext, Id, Machine } from '../contracts'
import { ENV_KEYS, readEnvFile, writeEnvFile } from './env-file'
import { readServiceState, writeServiceState } from './service-state'
import { refreshTokenCopies } from './token-copies'

const engineActor = (memberId: Id | null): Actor => ({
  kind: 'engine',
  memberId,
  machineId: null,
  role: 'owner'
})

export async function ensureOwner(context: Pick<EngineContext, 'members'>): Promise<Id> {
  const members = await context.members.list(engineActor(null))
  const owner = members.find((member) => member.role === 'owner')
  if (owner) {
    return owner.id
  }
  const added = await context.members.add(engineActor(null), os.userInfo().username, 'owner')
  return added.id
}

/**
 * Makes sure there is an owner, this computer is a machine and the env file holds its token.
 * After an install or upgrade, run agents is turned off.
 */
export async function prepareHostMachine(
  context: EngineContext,
  files: { envFile: string; stateFile: string },
  version: string,
  centralMemberId?: Id | null
): Promise<Machine> {
  const state = readServiceState(files.stateFile)
  // A teammate's computer acts as whoever its central login names, not as the first owner.
  const ownerId = centralMemberId ?? (await ensureOwner(context))
  const actor = engineActor(ownerId)
  const machines = await context.machines.list(actor)
  let machine =
    machines.find((candidate) => candidate.id === state.machineId) ??
    (await context.machines.register(actor, { name: os.hostname(), kind: 'computer' }))
  if (state.version !== version) {
    machine = await context.machines.setRunAgents(actor, machine.id, false)
  }
  writeServiceState(files.stateFile, { machineId: machine.id, version })

  await ensureHostToken(context, files.envFile, actor, machine.id)
  return machine
}

async function ensureHostToken(
  context: EngineContext,
  envFile: string,
  actor: Actor,
  machineId: Id,
  replace = false
): Promise<void> {
  const env = readEnvFile(envFile)
  const token = env[ENV_KEYS.token]
  const holder = token ? await context.authenticator.authenticate(token) : null
  if (holder?.machineId !== machineId || replace) {
    const issued = await context.machines.issueToken(actor, machineId)
    writeEnvFile(envFile, { ...env, [ENV_KEYS.token]: issued.token })
    refreshTokenCopies(token, issued.token)
  }
}

/** Run agents went off while agents were at work: their token still stands, with a machine's rights. */
async function keepsAgentToken(context: EngineContext, machineId: Id): Promise<boolean> {
  const kept = await context.db.query(
    `SELECT 1 FROM machine_tokens t JOIN machines m ON m.id = t.machine_id
     WHERE m.id = $1 AND t.machine_only AND NOT m.run_agents`,
    [machineId]
  )
  return kept.length > 0
}

/**
 * Turning run agents off deletes the token, so a running service writes a new one.
 * Only that event does: a revoked token stays revoked.
 */
export async function followRunAgentsOff(
  context: EngineContext,
  envFile: string,
  machineId: Id,
  centralMemberId?: Id | null,
  checkMs = 1000
): Promise<() => void> {
  const actor = engineActor(centralMemberId ?? (await ensureOwner(context)))
  // The service may have stopped while agents were finishing.
  let pending = await keepsAgentToken(context, machineId)
  let busy = false
  const unsubscribe = context.events.subscribe((event) => {
    if (
      event.type === 'machine.run-agents' &&
      event.data.machineId === machineId &&
      event.data.runAgents === false
    ) {
      pending = true
    }
  })
  // Waits for the feed to start, so no change made after this returns is missed.
  await context.events.since(Number.MAX_SAFE_INTEGER, 1)

  const reissue = async (): Promise<void> => {
    // The new token speaks for a person, so no agent run may still be around to read it.
    const running = await context.db.query(
      'SELECT 1 FROM claims WHERE machine_id = $1 AND expires_at > $2 LIMIT 1',
      [machineId, context.clock.now()]
    )
    if (running.length > 0) {
      return
    }
    pending = false
    await ensureHostToken(
      context,
      envFile,
      actor,
      machineId,
      await keepsAgentToken(context, machineId)
    )
  }
  const timer = setInterval(() => {
    if (!pending || busy) {
      return
    }
    busy = true
    reissue()
      .catch((error: unknown) => {
        pending = true
        console.error('Could not write a new token for this computer', error)
      })
      .finally(() => {
        busy = false
      })
  }, checkMs)
  return () => {
    clearInterval(timer)
    unsubscribe()
  }
}
