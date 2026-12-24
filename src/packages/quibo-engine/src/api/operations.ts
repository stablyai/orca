import {
  CLAIM_HEARTBEAT_MS,
  EngineError,
  type Actor,
  type EngineContext,
  type EngineOperations,
  type Id
} from '../contracts'

/** [required, maximum] arguments after the actor. The only methods a caller can reach. */
type Arity = readonly [number, number]

const OPERATIONS: { [G in keyof EngineOperations]: Record<keyof EngineOperations[G], Arity> } = {
  tickets: {
    list: [0, 1],
    get: [1, 1],
    create: [1, 1],
    createInternal: [1, 1],
    update: [3, 3],
    link: [2, 2],
    mirror: [1, 1],
    comment: [2, 2],
    comments: [1, 1],
    history: [1, 1],
    outcomes: [0, 1],
    repeatedFailures: [1, 1]
  },
  members: {
    list: [0, 0],
    add: [2, 2],
    setRole: [2, 2],
    remove: [1, 1],
    createLogin: [1, 2],
    projects: [0, 0],
    addProject: [1, 1]
  },
  claims: {
    claim: [2, 2],
    heartbeat: [1, 1],
    release: [1, 1],
    holds: [1, 1],
    get: [1, 1],
    list: [0, 1]
  },
  machines: {
    list: [0, 0],
    get: [1, 1],
    register: [1, 1],
    issueToken: [1, 1],
    revokeToken: [1, 1],
    setRunAgents: [2, 3],
    setOwnerKey: [2, 2],
    remove: [1, 1],
    seen: [2, 2]
  },
  workflows: { list: [0, 0], get: [1, 1], save: [1, 1], setOverride: [2, 2] },
  definitions: { list: [0, 0], get: [2, 2], save: [1, 1], setDisabled: [3, 3] },
  approvals: { list: [0, 1], request: [2, 2], decide: [2, 3], allowMachineOnce: [2, 2] },
  autoStart: { get: [0, 0], set: [1, 1] },
  broker: { status: [0, 0], take: [1, 1], check: [1, 1] },
  budget: {
    list: [0, 0],
    set: [1, 1],
    record: [1, 1],
    spend: [1, 1],
    usage: [1, 1],
    mayClaim: [2, 2]
  },
  doctor: { limits: [0, 0], setLimits: [1, 1] },
  goals: {
    list: [0, 0],
    create: [1, 1],
    addMilestone: [1, 1],
    link: [2, 2],
    measure: [2, 2],
    setClosed: [2, 2]
  },
  evaluations: { start: [1, 1] },
  dispatcher: { launch: [1, 2], waitingToSync: [0, 0] },
  recovery: { cancel: [1, 1], remove: [1, 1] },
  reconciler: { run: [0, 0] },
  orca: {
    status: [0, 0],
    listBots: [0, 0],
    createBot: [1, 1],
    deleteBot: [1, 1],
    listAutomations: [0, 0],
    createAutomation: [1, 1],
    deleteAutomation: [1, 1],
    readQuota: [0, 1]
  }
}

/**
 * Stops a runner that lost its claim from writing over the new holder. No takeover can happen
 * while a lease is live, so requiring a full heartbeat of it left covers the write that follows.
 */
async function requireStillHeld(context: EngineContext, actor: Actor, ticketId: Id): Promise<void> {
  if (actor.kind === 'person' || actor.kind === 'engine') {
    return
  }
  const [claim] = await context.db.query<{ machine_id: string; expires_at: Date }>(
    'SELECT machine_id, expires_at FROM claims WHERE ticket_id = $1',
    [ticketId]
  )
  const needed = context.clock.now().getTime() + CLAIM_HEARTBEAT_MS
  const held = claim?.machine_id === actor.machineId && claim.expires_at.getTime() > needed
  if (claim ? !held : actor.role === 'cloud-runner') {
    throw new EngineError('claim-lost', `This machine no longer holds ${ticketId}`)
  }
}

const AT_WORK = new Set<string>(['running', 'stopping'])
const SET_BY_ENGINE = new Set([...AT_WORK, 'needs-approval'])

/**
 * By hand these would claim work or a question that is not there, or leave an agent running unseen.
 * Only a cloud runner reports its own run through here; other runs are written inside the engine.
 */
async function requireStatusByHand(
  context: EngineContext,
  actor: Actor,
  ticketId: Id,
  changes: unknown
): Promise<void> {
  const status =
    typeof changes === 'object' && changes !== null && 'status' in changes ? changes.status : null
  if (typeof status !== 'string' || actor.role === 'cloud-runner') {
    return
  }
  if (SET_BY_ENGINE.has(status)) {
    throw new EngineError('invalid', `Only the engine sets the status ${status}`)
  }
  // The engine stops the agent itself when its ticket is opened again.
  if (status !== 'open' && AT_WORK.has((await context.tickets.get(actor, ticketId)).status)) {
    throw new EngineError('invalid', 'An agent has this ticket: cancel it first')
  }
}

function isGroup(group: string): group is keyof EngineOperations {
  return Object.hasOwn(OPERATIONS, group)
}

// Why an allowlist: an operation added later is closed to the doctor until someone opens it.
const DOCTOR_READS = new Set(['tickets.get', 'tickets.comments', 'tickets.history'])

function lookUp(method: unknown): { group: keyof EngineOperations; name: string; arity: Arity } {
  const [group, name, extra] = typeof method === 'string' ? method.split('.') : []
  if (group && name && extra === undefined && isGroup(group)) {
    const methods: Record<string, Arity> = OPERATIONS[group]
    if (Object.hasOwn(methods, name)) {
      return { group, name, arity: methods[name] }
    }
  }
  throw new EngineError('not-found', 'No such method')
}

/** The one path every client's call takes; `actor` comes from the token, never from the caller. */
export async function callOperation(
  context: EngineContext,
  actor: Actor,
  method: unknown,
  args: unknown
): Promise<unknown> {
  const { group, name, arity } = lookUp(method)
  if (actor.kind === 'doctor' && !DOCTOR_READS.has(`${group}.${name}`)) {
    throw new EngineError('forbidden', 'The doctor can only read tickets')
  }
  const [required, maximum] = arity
  if (!Array.isArray(args)) {
    throw new EngineError('invalid', 'args must be an array')
  }
  const values: unknown[] = [...args]
  // JSON turns a skipped optional argument into null, which would defeat its default.
  while (values.length > required && values.at(-1) === null) {
    values.pop()
  }
  if (values.length < required || values.length > maximum) {
    throw new EngineError('invalid', `Wrong number of arguments for ${group}.${name}`)
  }
  // Clearing a runner override or a link takes a null; elsewhere the services would crash on one.
  if (name !== 'setOverride' && name !== 'link' && values.slice(0, required).includes(null)) {
    throw new EngineError('invalid', `A required argument of ${group}.${name} is null`)
  }
  if (group === 'tickets' && (name === 'update' || name === 'comment')) {
    await requireStillHeld(context, actor, String(values[0]))
  }
  if (group === 'tickets' && name === 'update') {
    await requireStatusByHand(context, actor, String(values[0]), values[2])
  }
  // The claim service shows every claim to any actor; a cloud runner gets only its own.
  const ownOnly = group === 'claims' && actor.role === 'cloud-runner'
  if (ownOnly && name === 'list') {
    return context.claims.list(actor, actor.machineId ?? '')
  }
  if (ownOnly && name === 'get') {
    const claim = await context.claims.get(actor, String(values[0]))
    return claim?.machineId === actor.machineId ? claim : null
  }
  // `group` and `name` come from the allowlist typed against EngineOperations.
  const service: object = context[group]
  return Reflect.apply(Reflect.get(service, name), service, [actor, ...values])
}
