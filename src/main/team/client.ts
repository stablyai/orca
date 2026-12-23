import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ClientConfig, Directory } from '../../shared/team/contracts'
import { request } from './http'
import { z } from 'zod'

const uuid = lazyZodSchema(() => z.uuid())
const directoryResult = lazyZodSchema(() => {
  const person = z.object({ actorId: uuid, displayName: z.string() })
  return z.object({
    humans: z.array(person),
    agents: z.array(
      person.extend({
        provider: z.string().nullish(),
        published: z.boolean(),
        online: z.boolean(),
        revision: z.number().int()
      })
    )
  })
})
const clients = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z.object({ operation: z.literal('directory'), input: z.null() }),
    z.object({ operation: z.literal('rooms'), input: z.null() }),
    z.object({
      operation: z.literal('create'),
      input: z.object({
        key: uuid,
        kind: z.enum(['direct', 'group']),
        title: z.string().max(120).optional(),
        members: z.array(uuid).max(64)
      })
    }),
    z.object({
      operation: z.literal('publish'),
      input: z.object({
        key: uuid,
        agentId: uuid,
        published: z.boolean(),
        expectedRevision: z.number().int()
      })
    }),
    z.object({ operation: z.literal('room'), input: z.object({ roomId: uuid }) }),
    z.object({
      operation: z.literal('member'),
      input: z.object({ key: uuid, roomId: uuid, actorId: uuid, active: z.boolean() })
    }),
    z.object({
      operation: z.literal('send'),
      input: z.object({
        roomId: uuid,
        post: z.object({
          clientMessageId: uuid,
          threadRootId: uuid.optional(),
          replyToId: uuid.optional(),
          text: z.string().min(1).max(16000),
          mentionIds: z.array(uuid).max(64)
        })
      })
    }),
    z.object({
      operation: z.literal('events'),
      input: z.object({ roomId: uuid, after: z.number().int().nonnegative() })
    }),
    z.object({ operation: z.literal('run'), input: z.object({ runId: uuid }) })
  ])
)

export function readClientConfig(): ClientConfig | null {
  const memberId = uuid.safeParse(process.env.ORCA_TEAM_MEMBER_ID)
  const raw = process.env.ORCA_TEAM_URL
  if (!raw || !memberId.success || !URL.canParse(raw)) {
    return null
  }
  const url = new URL(raw)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port === '8788'
  ) {
    return null
  }
  return { url: url.origin, memberId: memberId.data.toLowerCase() }
}

export async function callTeam(config: ClientConfig, operation: unknown, value: unknown) {
  const action = clients.parse({ operation, input: value })
  function api(path: string, method = 'GET', body?: unknown, key?: string) {
    return request(`${config.url}/v1/${path}`, method, body, {
      'X-Member-Id': config.memberId,
      ...(key ? { 'Idempotency-Key': key } : {})
    })
  }
  const { operation: op, input } = action
  switch (op) {
    case 'directory': {
      let maintainer = false
      const directory = await request(
        `${config.url}/v1/directory`,
        'GET',
        undefined,
        { 'X-Member-Id': config.memberId },
        (headers) => {
          maintainer = headers.get('X-Team-Maintainer') === 'true'
        }
      )
      return { ...directoryResult.parse(directory), maintainer } satisfies Directory
    }
    case 'rooms':
      return api('rooms')
    case 'run':
      return api(`runs/${input.runId}`)
    case 'room':
      return api(`rooms/${input.roomId}`)
    case 'create': {
      const { key, ...body } = input
      return api('rooms', 'POST', body, key)
    }
    case 'events':
      return api(`rooms/${input.roomId}/events?after=${input.after}&waitSeconds=3`)
    case 'send':
      return api(`rooms/${input.roomId}/messages`, 'POST', input.post)
    case 'member':
      return api(
        `rooms/${input.roomId}/members/${input.actorId}`,
        'PUT',
        { active: input.active },
        input.key
      )
    case 'publish':
      return api(
        `agents/${input.agentId}/publication`,
        'PUT',
        { published: input.published, expectedRevision: input.expectedRevision },
        input.key
      )
  }
}
