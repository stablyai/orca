import { randomUUID } from 'node:crypto'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { EdgeDevice } from '@orca-cloud/push-contract/edge-link-messages'
import type {
  ApnsEnvironment,
  PushDeviceSummary,
  PushPlatform
} from '@orca-cloud/push-contract/device-registration-messages'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'

const DEVICE_CAP_LOCK_PREFIX = 'orca-push-device-cap:'

export type PushDeviceRegistration = {
  registrationId: string
  hostFingerprint: string
  deviceId: string
  platform: PushPlatform
  token: string
  apnsEnvironment?: ApnsEnvironment
  dead: boolean
}

export type PushDeviceUpsertResult =
  | { ok: true; registrationId: string }
  | { ok: false; reason: 'too_many_devices' }

export type PushDeviceUpsert = {
  hostFingerprint: string
  deviceId: string
  platform: PushPlatform
  token: string
  apnsEnvironment?: ApnsEnvironment
}

function toRegistration(row: SqlRow): PushDeviceRegistration {
  const apnsEnvironment = row.apns_environment
  return {
    registrationId: String(row.registration_id),
    hostFingerprint: String(row.host_fingerprint),
    deviceId: String(row.device_id),
    platform: String(row.platform) as PushPlatform,
    token: String(row.token),
    ...(apnsEnvironment === null || apnsEnvironment === undefined
      ? {}
      : { apnsEnvironment: String(apnsEnvironment) as ApnsEnvironment }),
    dead: row.dead_at !== null && row.dead_at !== undefined
  }
}

export class PushDeviceRegistryStore {
  constructor(
    private readonly database: PushDatabase,
    private readonly now: () => number = Date.now
  ) {}

  // Stable host/device registration IDs preserve desktop references across phone re-registration; only tokens rotate.
  async upsert(input: PushDeviceUpsert): Promise<PushDeviceUpsertResult> {
    // Lock-free is safe: one read of a live, identical row orders this call before any later change.
    const current = await this.findByDevice(input.hostFingerprint, input.deviceId)
    if (
      current &&
      !current.dead &&
      current.platform === input.platform &&
      current.token === input.token &&
      current.apnsEnvironment === input.apnsEnvironment
    ) {
      return { ok: true, registrationId: current.registrationId }
    }
    const now = this.now()
    return await this.database.transaction<PushDeviceUpsertResult>(async (transaction) => {
      // deviceId is caller-chosen, so counting and inserting must not interleave
      // or a burst of new ids would walk straight past the cap.
      await transaction.lockQuotaScope(`${DEVICE_CAP_LOCK_PREFIX}${input.hostFingerprint}`)
      const [existing] = await transaction.query(
        'SELECT registration_id FROM push_devices WHERE host_fingerprint = ? AND device_id = ?',
        [input.hostFingerprint, input.deviceId]
      )
      if (existing) {
        const registrationId = String(existing.registration_id)
        await transaction.query(
          `UPDATE push_devices
           SET platform = ?, token = ?, apns_environment = ?,
               dead_at = NULL, updated_at = ?
           WHERE registration_id = ?`,
          [input.platform, input.token, input.apnsEnvironment ?? null, now, registrationId]
        )
        return { ok: true, registrationId }
      }
      const [countRow] = await transaction.query(
        'SELECT COUNT(*) AS devices FROM push_devices WHERE host_fingerprint = ?',
        [input.hostFingerprint]
      )
      if (Number(countRow?.devices ?? 0) >= PUSH_LIMITS.maxDevicesPerHost) {
        return { ok: false, reason: 'too_many_devices' }
      }
      const registrationId = randomUUID()
      await transaction.query(
        `INSERT INTO push_devices
         (registration_id, host_fingerprint, device_id, platform, token, apns_environment,
          dead_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        [
          registrationId,
          input.hostFingerprint,
          input.deviceId,
          input.platform,
          input.token,
          input.apnsEnvironment ?? null,
          now,
          now
        ]
      )
      return { ok: true, registrationId }
    })
  }

  async deleteOwned(hostFingerprint: string, registrationId: string): Promise<boolean> {
    return this.database.transaction(async (transaction) => {
      await transaction.lockQuotaScope(`${DEVICE_CAP_LOCK_PREFIX}${hostFingerprint}`)
      const [result] = await transaction.query(
        'DELETE FROM push_devices WHERE registration_id = ? AND host_fingerprint = ?',
        [registrationId, hostFingerprint]
      )
      return Number(result?.changes ?? 0) > 0
    })
  }

  // Every phone of one host as the push edge stores it, versioned by its last change.
  async exportForEdge(hostFingerprint: string, registrationId?: string): Promise<EdgeDevice[]> {
    const one = registrationId === undefined ? '' : ' AND registration_id = ?'
    const rows = await this.database.query(
      `SELECT registration_id, platform, token, apns_environment, dead_at, updated_at
       FROM push_devices WHERE host_fingerprint = ?${one} LIMIT ?`,
      [
        hostFingerprint,
        ...(registrationId === undefined ? [] : [registrationId]),
        PUSH_LIMITS.maxDevicesPerHost
      ]
    )
    return rows.map((row) => ({
      registrationId: String(row.registration_id),
      platform: String(row.platform) as PushPlatform,
      token: String(row.token),
      ...(row.apns_environment ? { apnsEnvironment: row.apns_environment as ApnsEnvironment } : {}),
      dead: row.dead_at !== null && row.dead_at !== undefined,
      version: Number(row.updated_at)
    }))
  }

  async list(hostFingerprint: string): Promise<PushDeviceSummary[]> {
    const rows = await this.database.query(
      // Bounded by the device-list response limit, so an
      // oversized table degrades to a truncated list instead of a 500.
      `SELECT registration_id, device_id, platform, dead_at
       FROM push_devices WHERE host_fingerprint = ? ORDER BY created_at ASC LIMIT ?`,
      [hostFingerprint, PUSH_LIMITS.maxDevicesPerHost]
    )
    return rows.map((row) => ({
      registrationId: String(row.registration_id),
      deviceId: String(row.device_id),
      platform: String(row.platform) as PushPlatform,
      dead: row.dead_at !== null && row.dead_at !== undefined
    }))
  }

  async findOwned(
    hostFingerprint: string,
    registrationIds: readonly string[]
  ): Promise<Map<string, PushDeviceRegistration>> {
    if (registrationIds.length === 0) {
      return new Map()
    }
    const placeholders = registrationIds.map(() => '?').join(', ')
    const rows = await this.database.query(
      `SELECT registration_id, host_fingerprint, device_id, platform, token, apns_environment,
              dead_at
       FROM push_devices
       WHERE host_fingerprint = ? AND registration_id IN (${placeholders})`,
      [hostFingerprint, ...registrationIds]
    )
    return new Map(
      rows.map((row) => {
        const registration = toRegistration(row)
        return [registration.registrationId, registration]
      })
    )
  }

  async findById(registrationId: string): Promise<PushDeviceRegistration | null> {
    const [row] = await this.database.query(
      `SELECT registration_id, host_fingerprint, device_id, platform, token, apns_environment,
              dead_at
       FROM push_devices WHERE registration_id = ?`,
      [registrationId]
    )
    return row ? toRegistration(row) : null
  }

  private async findByDevice(
    hostFingerprint: string,
    deviceId: string
  ): Promise<PushDeviceRegistration | null> {
    const [row] = await this.database.query(
      `SELECT registration_id, host_fingerprint, device_id, platform, token, apns_environment,
              dead_at
       FROM push_devices WHERE host_fingerprint = ? AND device_id = ?`,
      [hostFingerprint, deviceId]
    )
    return row ? toRegistration(row) : null
  }

  async markDead(observed: PushDeviceRegistration): Promise<void> {
    await this.database.query(
      `UPDATE push_devices SET dead_at = ?, updated_at = ? WHERE registration_id = ? AND token = ? AND platform = ? AND COALESCE(apns_environment, '') = ?`,
      [
        this.now(),
        this.now(),
        observed.registrationId,
        observed.token,
        observed.platform,
        observed.apnsEnvironment ?? ''
      ]
    )
  }
}
