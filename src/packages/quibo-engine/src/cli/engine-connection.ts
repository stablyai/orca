import { readFileSync } from 'node:fs'
import { CONNECT_PATH, PROTOCOL_HEADER, PROTOCOL_VERSION, RPC_PATH } from '../api/protocol'
import { parseEngineBuild } from '../api/engine-build'
import {
  EngineError,
  type Actor,
  type EngineBuild,
  type EngineErrorCode,
  type EngineOperations
} from '../contracts'

export const URL_ENV = 'QUIBO_ENGINE_URL'
export const TOKEN_ENV = 'QUIBO_ENGINE_TOKEN'
export const TOKEN_FILE_ENV = 'QUIBO_ENGINE_TOKEN_FILE'

type Operation<G extends keyof EngineOperations, N extends keyof EngineOperations[G]> = Extract<
  EngineOperations[G][N],
  (...args: never[]) => unknown
>

export type EngineConnection = {
  call: <G extends keyof EngineOperations, N extends keyof EngineOperations[G] & string>(
    group: G,
    name: N,
    ...args: Parameters<Operation<G, N>>
  ) => Promise<Awaited<ReturnType<Operation<G, N>>>>
  actor: () => Promise<Actor>
  /** Null from an engine that does not say (before Q-384). */
  build: () => Promise<EngineBuild | null>
}

function readTokenFile(file: string | undefined): string | undefined {
  if (!file) {
    return undefined
  }
  try {
    return readFileSync(file, 'utf8').trim()
  } catch {
    throw new EngineError('invalid', `Cannot read ${TOKEN_FILE_ENV}: ${file}`)
  }
}

/** The token is never taken from argv, where other users of the machine could read it. */
export function connectFromEnvironment(env: NodeJS.ProcessEnv = process.env): EngineConnection {
  const url = env[URL_ENV]
  const token = env[TOKEN_ENV] || readTokenFile(env[TOKEN_FILE_ENV])
  if (!url || !token) {
    throw new EngineError('invalid', `Set ${URL_ENV} and ${TOKEN_ENV} (or ${TOKEN_FILE_ENV})`)
  }

  // `localhost:7741` parses as a URL whose scheme is `localhost`.
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    throw new EngineError('invalid', `${URL_ENV} must be like http://127.0.0.1:7741, not ${url}`)
  }

  // Replies are taken at the engine's word: both ends are built from the same contracts.
  const send = async (path: string, body?: unknown): Promise<ReturnType<typeof JSON.parse>> => {
    let response: Response
    let reply: {
      error?: { code: EngineErrorCode; message: string }
      result?: unknown
      actor?: unknown
      engine?: unknown
    }
    try {
      response = await fetch(new URL(path, url), {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
          'content-type': 'application/json'
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      reply = JSON.parse(await response.text())
    } catch {
      throw new EngineError('offline', `No Quibo engine answered at ${url}`)
    }
    if (reply.error) {
      throw new EngineError(reply.error.code, reply.error.message)
    }
    return reply
  }

  return {
    async call(group, name, ...args) {
      return (await send(RPC_PATH, { method: `${group}.${name}`, args })).result
    },
    async actor() {
      return (await send(CONNECT_PATH)).actor
    },
    async build() {
      return parseEngineBuild((await send(CONNECT_PATH)).engine) ?? null
    }
  }
}
