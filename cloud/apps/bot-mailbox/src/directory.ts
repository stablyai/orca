import { randomUUID } from 'node:crypto'
import { requireRight, type Device } from './enrollment.js'
import { check, type publications } from './protocol.js'
import type { Store } from './store.js'
import type { Publication } from './types.js'

type Row = Omit<Publication, 'allowFrom'> & {
  allowFrom: string
  lastPollAt: number | null
  permissions: string
}
const live = `SELECT p.publicationId,p.deviceId,p.localBotKey,p.generation,p.displayName,p.description,
  p.allowFrom,d.permissions,d.lastPollAt FROM publications p JOIN devices d
  ON p.spaceId=d.spaceId AND p.deviceId=d.deviceId
  WHERE p.spaceId=:space AND p.active=1 AND d.revokedAt IS NULL`

function permittedSources(target: Row, deviceId: string, sources: string[]) {
  if (!JSON.parse(target.permissions).includes('receive')) return []
  const allow = JSON.parse(target.allowFrom) as Publication['allowFrom']
  return allow === 'space' || allow.includes('device:' + deviceId)
    ? sources
    : sources.filter((id) => allow.includes(id))
}

export function resolveRoute(s: Store, device: Device, sourceId: string, targetId: string) {
  check(sourceId !== targetId, 400, 'self_loop')
  const source = s.get<Row>(live + ' AND p.publicationId=?', sourceId)
  const target = s.get<Row>(live + ' AND p.publicationId=?', targetId)
  check(
    source?.deviceId === device.deviceId &&
      target &&
      permittedSources(target, device.deviceId, [sourceId]).length,
    403,
    'route_denied'
  )
  return target.deviceId
}

export function replace(s: Store, device: Device, input: ReturnType<typeof publications>) {
  requireRight(device, 'publish')
  const { generation, items } = input
  check(generation === device.generation + 1, 409, 'stale_generation')
  s.run(
    'UPDATE devices SET generation=? WHERE spaceId=:space AND deviceId=?',
    generation,
    device.deviceId
  )
  s.withdraw(device.deviceId)
  const result = items.map((p) => {
    const publicationId = randomUUID()
    s.run(
      `INSERT INTO publications(spaceId,publicationId,deviceId,localBotKey,generation,displayName,description,allowFrom,active)
      VALUES(:space,?,?,?,?,?,?,?,1)`,
      publicationId,
      device.deviceId,
      p.localBotKey,
      generation,
      p.displayName,
      p.description,
      JSON.stringify(p.allowFrom)
    )
    return { ...p, publicationId, generation, deviceId: device.deviceId }
  })
  return { generation, revision: s.revision(), publications: result }
}

export function directory(s: Store, device: Device) {
  const rows = s.all<Row>(live)
  const own = rows.filter((p) => p.deviceId === device.deviceId).map((p) => p.publicationId)
  const publications = rows.flatMap((p) => {
    const mine = p.deviceId === device.deviceId
    const allowedSources = mine ? undefined : permittedSources(p, device.deviceId, own)
    if (!mine && !(device.permissions.includes('send') && allowedSources?.length)) return []
    const { publicationId, deviceId, displayName, description, generation, lastPollAt } = p
    return [
      {
        publicationId,
        deviceId,
        displayName,
        description,
        generation,
        allowedSources,
        online: lastPollAt !== null && lastPollAt > s.now() - 60000,
        ...(mine ? { localBotKey: p.localBotKey, allowFrom: JSON.parse(p.allowFrom) } : {})
      }
    ]
  })
  return {
    instanceId: s.instanceId,
    spaceId: s.spaceId,
    revision: s.revision(),
    generation: device.generation,
    publications
  }
}
