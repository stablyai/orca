// A session runs in a host process of GJC's broker, which an ACP process that dies leaves working.
// GJC's own `sdk session close` then ends that one host: the broker matches its generation, waits
// for its exit and only ever signals the process it recorded for it.

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AcpSessionHost } from '../acp/acp-dialects/acp-hosted-session-dialect'
import type { AcpSharedProcessLaunch } from '../acp/launch/acp-account-binding'
import type { AcpExtensionRequest } from '../acp/protocol/acp-session-runtime-options'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { runGajaeCodeSessionCommand } from './gajae-code-broker'

const hostSchema = lazyZodSchema(() =>
  z.object({ endpointGeneration: z.number(), endpointIncarnation: z.string() })
)
const sessionsSchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      sessions: z.array(
        z.looseObject({
          sessionId: z.string(),
          live: z.boolean(),
          pid: z.number().int().positive().optional(),
          activity: z.looseObject({ state: z.string() }).optional()
        })
      )
    })
  })
)
const closeSchema = lazyZodSchema(() =>
  z.looseObject({ ok: z.boolean(), error: z.looseObject({ code: z.string() }).optional() })
)

/** The live row GJC's broker keeps for a session. */
function liveRow(answer: unknown, sessionId: string) {
  const { sessions } = sessionsSchema.parse(answer).result
  const matches = sessions.filter((row) => row.sessionId === sessionId && row.live)
  if (matches.length > 1) {
    throw new Error('Gajae Code listed conflicting live hosts for this session')
  }
  return matches[0]
}

export async function readGajaeCodeSessionHost(
  request: AcpExtensionRequest,
  sessionId: string
): Promise<AcpSessionHost | undefined> {
  const answer = await request('_gjc/sdk/global', {
    operation: 'session.list',
    input: { resolveSessionId: sessionId }
  })
  return hostSchema.safeParse(liveRow(answer, sessionId)).data
}

export async function readGajaeCodeHostPid(request: AcpExtensionRequest, sessionId: string) {
  const answer = await request('_gjc/sdk/global', {
    operation: 'session.list',
    input: { resolveSessionId: sessionId }
  })
  return liveRow(answer, sessionId)?.pid
}

/** Resolves once `host` is gone and no other one works on the session. Any other is never closed: an
 *  idle one is left to its next opener, but a busy one may be running this chat's own message. */
export async function closeGajaeCodeSessionHost(
  launch: AcpSharedProcessLaunch,
  sessionId: string,
  host: AcpSessionHost | undefined
): Promise<void> {
  let refusal = 'its host is unknown'
  if (host) {
    const answer = await runGajaeCodeSessionCommand(
      launch,
      // GJC replays a used key's first answer, so each attempt brings its own.
      ['close', sessionId, '--idempotency-key', randomUUID(), '--json-input-stdin', '--json'],
      JSON.stringify(host)
    )
    const { ok, error } = closeSchema.parse(answer)
    if (ok) {
      return
    }
    refusal = error?.code ?? refusal
  }
  // A refusal can also mean the host already ended or another took the session over.
  const row = liveRow(
    await runGajaeCodeSessionCommand(
      launch,
      ['raw', 'global', '--op', 'session.list', '--json-input-stdin', '--json'],
      JSON.stringify({ resolveSessionId: sessionId })
    ),
    sessionId
  )
  const current = hostSchema.safeParse(row).data
  const mayBeOurs = host && (!current || current.endpointIncarnation === host.endpointIncarnation)
  if (row && (mayBeOurs || row.activity?.state !== 'idle')) {
    throw new Error(`GJC may still be running session ${sessionId}: ${refusal}`)
  }
}
