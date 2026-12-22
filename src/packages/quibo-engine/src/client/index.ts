import { WebSocket } from 'ws'
import {
  CONNECT_PATH,
  EVENTS_PATH,
  PROTOCOL_VERSION,
  RPC_PATH,
  type StreamMessage
} from '../api/protocol'
import {
  EngineError,
  type ClientOptions,
  type ConnectionState,
  type EngineClient,
  type EngineOperations,
  type Actor,
  type TicketEvent
} from '../contracts'
import { refusal, request, requestHeaders, EngineRefusal } from './request'

const ACTOR_KINDS: unknown[] = ['person', 'agent', 'machine', 'engine', 'doctor']

const isActor = (value: unknown): value is Actor =>
  typeof value === 'object' && value !== null && 'kind' in value && ACTOR_KINDS.includes(value.kind)

/** Engines before the dispatcher reported its cap leave `maxConcurrent` out: read it as null. */
export function parseMachine(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return value
  }
  const cap = 'maxConcurrent' in value ? value.maxConcurrent : undefined
  const valid = typeof cap === 'number' && Number.isInteger(cap) && cap > 0
  return { ...value, maxConcurrent: valid ? cap : null }
}

const PARSE_RESULT: Record<string, (result: unknown) => unknown> = {
  'machines.list': (result) => (Array.isArray(result) ? result.map(parseMachine) : result),
  'machines.get': parseMachine,
  'machines.register': parseMachine,
  'machines.setRunAgents': parseMachine,
  'machines.seen': parseMachine
}

const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 10_000
const CONNECT_TIMEOUT_MS = 10_000
const CALL_TIMEOUT_MS = 60_000
/** The engine pings every 5s, so this much silence means the link is dead. */
const SILENCE_MS = 15_000

const METHODS: { [G in keyof EngineOperations]: Record<keyof EngineOperations[G], true> } = {
  tickets: {
    list: true,
    get: true,
    create: true,
    update: true,
    comment: true,
    comments: true,
    history: true
  },
  members: {
    list: true,
    add: true,
    setRole: true,
    remove: true,
    createLogin: true,
    projects: true,
    addProject: true
  },
  claims: { claim: true, heartbeat: true, release: true, holds: true, get: true, list: true },
  machines: {
    list: true,
    get: true,
    register: true,
    issueToken: true,
    revokeToken: true,
    setRunAgents: true,
    seen: true
  },
  workflows: { list: true, get: true, save: true, setOverride: true },
  definitions: { list: true, get: true, save: true, setDisabled: true },
  approvals: { list: true, request: true, decide: true, allowMachineOnce: true },
  budget: { list: true, set: true, record: true, spend: true, mayClaim: true },
  doctor: { limits: true, setLimits: true },
  goals: {
    list: true,
    create: true,
    addMilestone: true,
    link: true,
    measure: true,
    setClosed: true
  },
  dispatcher: { launch: true, waitingToSync: true },
  recovery: { cancel: true, remove: true },
  reconciler: { run: true },
  orca: {
    status: true,
    listBots: true,
    createBot: true,
    deleteBot: true,
    listAutomations: true,
    createAutomation: true,
    deleteAutomation: true,
    readQuota: true
  }
}

function subscribe<T>(listeners: Set<(value: T) => void>, listener: (value: T) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function emit<T>(listeners: Set<(value: T) => void>, value: T): void {
  for (const listener of listeners) {
    try {
      listener(value)
    } catch (error) {
      console.error('Engine client listener failed', error)
    }
  }
}

export function createEngineClient(options: ClientOptions): EngineClient {
  const stateListeners = new Set<(state: ConnectionState) => void>()
  const eventListeners = new Set<(event: TicketEvent) => void>()
  let state: ConnectionState = 'offline'
  let problem: string | null = null
  /** Last sequence delivered; a reconnect resumes after it. */
  let cursor: number | null = null
  let socket: WebSocket | null = null
  let connecting: Promise<void> | null = null
  let retry: NodeJS.Timeout | undefined
  let retryMs = FIRST_RETRY_MS
  /** Bumped by close(), so work started before it gives up. */
  let session = 0

  const setState = (next: ConnectionState): void => {
    if (state !== next) {
      state = next
      if (next === 'online') {
        problem = null
      }
      emit(stateListeners, next)
    }
  }

  const failed = (error: unknown): void => {
    const code = error instanceof EngineError ? error.code : 'offline'
    const refused =
      error instanceof EngineError && (code === 'unauthorized' || code === 'update-required')
        ? error
        : null
    // Offline behind an engine that answers (its database, say) keeps the engine's reason.
    problem = error instanceof EngineRefusal ? error.message : null
    setState(refused ? (code === 'unauthorized' ? 'unauthorized' : 'update-required') : 'offline')
    // A refused token will not start working by asking again.
    if (code !== 'unauthorized') {
      clearTimeout(retry)
      retry = setTimeout(() => void attempt().catch(() => {}), retryMs)
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
    }
  }

  const openStream = (own: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const url = new URL(EVENTS_PATH, options.url)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      if (cursor !== null) {
        url.searchParams.set('since', String(cursor))
      }
      const stream = new WebSocket(url, {
        headers: requestHeaders(options),
        handshakeTimeout: CONNECT_TIMEOUT_MS
      })
      socket = stream
      let ready = false
      let silence: NodeJS.Timeout | undefined
      const heard = (): void => {
        clearTimeout(silence)
        silence = setTimeout(() => stream.terminate(), SILENCE_MS)
      }
      heard()
      stream.on('ping', heard)
      stream.on('message', (data) => {
        heard()
        if (own !== session) {
          return
        }
        const message: StreamMessage = JSON.parse(String(data))
        if (message.type === 'ready') {
          ready = true
          cursor ??= message.sequence
          setState('online')
          resolve()
        } else if (cursor === null || message.event.sequence > cursor) {
          cursor = message.event.sequence
          emit(eventListeners, message.event)
        }
      })
      stream.on('unexpected-response', (_, response) => {
        const status = response.statusCode
        const code =
          status === 401 ? 'unauthorized' : status === 426 ? 'update-required' : 'offline'
        reject(refusal(code, `The engine refused live updates (${status})`))
        stream.terminate()
      })
      // 'close' follows every error and does the work.
      stream.on('error', () => {})
      stream.on('close', () => {
        clearTimeout(silence)
        const lost = new EngineError('offline', 'The connection to the engine closed')
        reject(lost)
        if (ready && own === session) {
          failed(lost)
        }
      })
    })

  const open = async (own: number): Promise<void> => {
    const hello = await request(options, CONNECT_PATH, CONNECT_TIMEOUT_MS)
    if (hello.protocol !== PROTOCOL_VERSION) {
      throw new EngineError('update-required', 'This app and the engine differ: update Quibo')
    }
    if (own !== session) {
      throw new EngineError('offline', 'The client was closed')
    }
    await openStream(own)
    retryMs = FIRST_RETRY_MS
  }

  const attempt = (): Promise<void> => {
    const own = session
    const started: Promise<void> = open(own)
      .catch((error: unknown) => {
        if (own === session) {
          failed(error)
        }
        throw error
      })
      .finally(() => {
        if (connecting === started) {
          connecting = null
        }
      })
    connecting = started
    return started
  }

  const call = async (method: string, args: unknown[]): Promise<unknown> => {
    // Refused here and forgotten: nothing is queued or retried.
    if (state !== 'online') {
      if (state === 'unauthorized') {
        throw new EngineError('unauthorized', problem ?? 'The engine rejected this token')
      }
      throw state === 'update-required'
        ? new EngineError('update-required', problem ?? 'Update Quibo to make changes')
        : new EngineError('offline', problem ?? 'Offline: nothing can be changed or launched')
    }
    const used = socket
    try {
      const reply = await request(options, RPC_PATH, CALL_TIMEOUT_MS, {
        method,
        args
      })
      return PARSE_RESULT[method]?.(reply.result) ?? reply.result
    } catch (error) {
      const code = error instanceof EngineError ? error.code : null
      if (code === 'offline' || code === 'unauthorized' || code === 'update-required') {
        // Reconnecting finds out which state we are really in.
        used?.terminate()
      }
      throw error
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: METHODS is type-checked to list every operation
  const operations = Object.fromEntries(
    Object.entries(METHODS).map(([group, methods]) => [
      group,
      Object.fromEntries(
        Object.keys(methods).map((name) => [
          name,
          (...args: unknown[]) => call(`${group}.${name}`, args)
        ])
      )
    ])
  ) as EngineOperations

  return {
    ...operations,
    connect() {
      if (state === 'online') {
        return Promise.resolve()
      }
      if (connecting) {
        return connecting
      }
      clearTimeout(retry)
      // A refusal stays on show while it is checked again.
      if (state === 'offline') {
        setState('connecting')
      }
      return attempt()
    },
    close() {
      session += 1
      clearTimeout(retry)
      connecting = null
      socket?.terminate()
      socket = null
      problem = null
      setState('offline')
    },
    state: () => state,
    problem: () => problem,
    async actor() {
      const { actor } = await request(options, CONNECT_PATH, CONNECT_TIMEOUT_MS)
      if (!isActor(actor)) {
        throw new EngineError('offline', 'The engine did not say who is signed in')
      }
      return actor
    },
    onState: (listener) => subscribe(stateListeners, listener),
    onEvent: (listener) => subscribe(eventListeners, listener)
  }
}
