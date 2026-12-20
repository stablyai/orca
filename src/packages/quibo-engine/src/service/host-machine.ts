import os from 'node:os'
import type { Actor, EngineContext, Id, Machine } from '../contracts'
import { ENV_KEYS, readEnvFile, writeEnvFile } from './env-file'
import { readServiceState, writeServiceState } from './service-state'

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

  const env = readEnvFile(files.envFile)
  const token = env[ENV_KEYS.token]
  const holder = token ? await context.authenticator.authenticate(token) : null
  if (holder?.machineId !== machine.id) {
    const issued = await context.machines.issueToken(actor, machine.id)
    writeEnvFile(files.envFile, { ...env, [ENV_KEYS.token]: issued.token })
  }
  return machine
}
