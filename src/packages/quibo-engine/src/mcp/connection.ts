import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { CONNECT_PATH } from '../api/protocol'
import { request } from '../client/request'
import { EngineError, type ClientOptions } from '../contracts'

const AgentHello = z.object({ actor: z.object({ kind: z.literal('machine') }) })

/** The token comes from the environment or an owner-only file, never from arguments. */
export async function readConnection(
  env: NodeJS.ProcessEnv
): Promise<Pick<ClientOptions, 'url' | 'token'>> {
  const url = env.QUIBO_ENGINE_URL
  let token = env.QUIBO_ENGINE_TOKEN
  const file = env.QUIBO_ENGINE_TOKEN_FILE
  if (!token && file) {
    if (process.platform !== 'win32' && (await stat(file)).mode & 0o077) {
      throw new Error('QUIBO_ENGINE_TOKEN_FILE must be readable by its owner only (chmod 600)')
    }
    token = (await readFile(file, 'utf8')).trim()
  }
  if (!url || !token) {
    throw new Error('Set QUIBO_ENGINE_URL and QUIBO_ENGINE_TOKEN or QUIBO_ENGINE_TOKEN_FILE')
  }
  return { url, token }
}

/** A person's token would let whatever agent drives these tools act as that person. */
export async function assertAgentToken(options: ClientOptions): Promise<void> {
  const hello = await request(options, CONNECT_PATH, 10_000)
  if (!AgentHello.safeParse(hello).success) {
    throw new EngineError(
      'forbidden',
      'This token speaks as a person; use the token of a machine that runs agents'
    )
  }
}
