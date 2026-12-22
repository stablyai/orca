import { randomBytes, randomUUID } from 'node:crypto'
import { check, rights } from './protocol.js'
import { digest, type Store } from './store.js'
import type { Permission } from './types.js'

export type Device = { deviceId: string; generation: number; permissions: Permission[] }
const secret = () => randomBytes(32).toString('base64url')

export function invite(s: Store, permissions: string[]) {
  const inviteId = randomUUID()
  const code = secret()
  const expiresAt = s.now() + 600000
  s.run(
    `INSERT INTO invites(spaceId,inviteId,hash,permissions,expiresAt)
    VALUES(:space,?,?,?,?)`,
    inviteId,
    digest(code),
    JSON.stringify(rights(permissions)),
    expiresAt
  )
  return { inviteId, invite: code, expiresAt }
}

export function invites(s: Store) {
  return s.all('SELECT inviteId,expiresAt,usedAt,revokedAt FROM invites WHERE spaceId=:space')
}

export function revokeInvite(s: Store, id: string) {
  check(
    s.run(
      `UPDATE invites SET revokedAt=? WHERE spaceId=:space AND inviteId=? AND usedAt IS NULL`,
      s.now(),
      id
    ),
    404,
    'unknown_invite'
  )
}

export function redeem(s: Store, input: { invite: string; deviceName: string }) {
  const result = s.transaction(() => {
    const now = s.now()
    s.run(
      'UPDATE meta SET failures=0,windowStart=? WHERE spaceId=:space AND windowStart<=?',
      now,
      now - 60000
    )
    check(
      s.get<{ failures: number }>('SELECT failures FROM meta WHERE spaceId=:space')!.failures < 10,
      429,
      'enrollment_throttled'
    )
    const row = s.get<{ permissions: string }>(
      `UPDATE invites SET usedAt=? WHERE spaceId=:space AND hash=?
      AND expiresAt>? AND usedAt IS NULL AND revokedAt IS NULL RETURNING permissions`,
      now,
      digest(input.invite),
      now
    )
    if (!row) {
      s.run('UPDATE meta SET failures=failures+1 WHERE spaceId=:space')
      return
    }
    const token = secret()
    const deviceId = randomUUID()
    s.run(
      `INSERT INTO devices(spaceId,deviceId,name,tokenHash,permissions)
      VALUES(:space,?,?,?,?)`,
      deviceId,
      input.deviceName,
      digest(token),
      row.permissions
    )
    return {
      token,
      deviceId,
      instanceId: s.instanceId,
      spaceId: s.spaceId,
      permissions: JSON.parse(row.permissions) as Permission[]
    }
  })
  check(result, 403, 'invalid_invite')
  return result
}

export function authenticate(s: Store, authorization: string | undefined): Device {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1]
  check(token, 401, 'unauthorized')
  const row = s.get<{ deviceId: string; generation: number; permissions: string }>(
    `
    SELECT deviceId,generation,permissions FROM devices WHERE spaceId=:space AND tokenHash=? AND revokedAt IS NULL`,
    digest(token)
  )
  check(row, 401, 'unauthorized')
  return { ...row, permissions: JSON.parse(row.permissions) as Permission[] }
}

export function requireRight(device: Device, permission: Permission) {
  check(device.permissions.includes(permission), 403, 'permission_denied')
}

export function devices(s: Store) {
  return s.all(
    'SELECT deviceId,name,generation,permissions,lastPollAt,revokedAt FROM devices WHERE spaceId=:space'
  )
}

export function revoke(s: Store, deviceId: string) {
  s.transaction(() => {
    check(
      s.run(
        'UPDATE devices SET revokedAt=coalesce(revokedAt,?) WHERE spaceId=:space AND deviceId=?',
        s.now(),
        deviceId
      ),
      404,
      'unknown_device'
    )
    s.withdraw(deviceId)
  })
}
