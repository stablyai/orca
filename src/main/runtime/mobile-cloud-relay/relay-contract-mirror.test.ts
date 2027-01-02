import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isCanonicalHttpsOrigin } from '#shared/remote-runtime/relay/canonical-https-origin'
import * as closeCodes from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import {
  DeviceCredentialInstalledSchema,
  DeviceCredentialInstallStatusResultSchema,
  DeviceResumeConfirmedSchema
} from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import * as phone from '#shared/remote-runtime/relay/mobile-relay-phone-protocol'
import { RELAY_HOST_CLOSE_REASON } from '#shared/remote-runtime/relay/relay-host-close-reason'
import * as control from './control-channel/relay-control-protocol'
import { RelayControlRequests } from './control-channel/relay-control-requests'
import { RelayRegionCorrectionResponseSchema } from './region-selection/relay-region-correction-protocol'
import { RELAY_REGIONS, RelayRegionCatalogSchema } from './region-selection/relay-region-probe'

const CONTRACT = 'cloud/packages/relay-contract/src/index.ts'
// By path: the desktop type check doesn't cover these files.
const cloud: Record<string, unknown> = await import(
  /* @vite-ignore */ new URL(`../../../../${CONTRACT}`, import.meta.url).href
)

const schemaOf = (name: string): z.ZodType => {
  const schema = cloud[name]
  if (!(schema instanceof z.ZodType)) {
    throw new Error(`${name} is not a schema of ${CONTRACT}`)
  }
  return schema
}

type Shape = Record<string, unknown>
type MeantToDiffer = { at: string; cloud: unknown; app: unknown }

const isShape = (value: unknown): value is Shape => typeof value === 'object' && value !== null

// The order of keys and values, and descriptions, don't change what is accepted.
const inOneOrder = (key: string, value: unknown): unknown => {
  if (key === 'description' && typeof value === 'string') {
    return undefined
  }
  return (key === 'required' || key === 'enum') && Array.isArray(value) ? value.toSorted() : value
}

/** What a schema accepts, without the `type` name the relay adds outside its contract. */
function shapeOf(schema: z.ZodType): Shape {
  const { $schema: _dialect, ...shape } = z.toJSONSchema(schema, { io: 'input' })
  const variants = Array.isArray(shape.anyOf) ? shape.anyOf : [shape]
  for (const variant of variants) {
    delete variant.properties?.type
    variant.required = variant.required?.filter((key: string) => key !== 'type')
  }
  return JSON.parse(JSON.stringify(shape, inOneOrder))
}

function take(shape: Shape, path: string): unknown {
  const keys = path.split('.')
  const last = keys.pop()!
  const parent = keys.reduce<unknown>((at, key) => (isShape(at) ? at[key] : undefined), shape)
  if (!isShape(parent)) {
    return undefined
  }
  const value = parent[last]
  delete parent[last]
  return value
}

const int = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum })

const MESSAGES: [name: string, app: z.ZodType, meantToDiffer?: MeantToDiffer[]][] = [
  [
    'HostChallengeSchema',
    control.RelayHostChallengeMessageSchema,
    [
      // The same texts, written another way.
      {
        at: 'properties.relayEphemeralPublicKeyB64.pattern',
        cloud: '^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$',
        app: '^[A-Za-z0-9+/]{43}=$'
      },
      {
        at: 'properties.nonceB64.pattern',
        cloud: '^(?:[A-Za-z0-9+/]{4}){8}$',
        app: '^[A-Za-z0-9+/]{32}$'
      },
      // The desktop finds a malformed ciphertext when it opens it.
      {
        at: 'properties.ciphertextB64.pattern',
        cloud: '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$',
        app: undefined
      }
    ]
  ],
  ['HostHelloAckSchema', control.RelayHostHelloAckMessageSchema],
  [
    'ConnectionOpenSchema',
    control.RelayConnectionOpenMessageSchema,
    // The relay sends RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs, far below both.
    [{ at: 'properties.attachDeadlineMs.maximum', cloud: 24 * 60 * 60 * 1000, app: 60_000 }]
  ],
  ['DrainSchema', control.RelayDrainMessageSchema],
  ['HeartbeatSchema', control.RelayPingMessageSchema],
  ['KeepaliveOfferSchema', control.RelayKeepaliveOfferMessageSchema],
  ['InviteCreatedSchema', control.RelayInviteCreatedMessageSchema],
  ['DeviceCredentialInstalledSchema', control.RelayDeviceCredentialInstalledMessageSchema],
  ['DeviceCredentialInstalledSchema', DeviceCredentialInstalledSchema],
  [
    'DeviceCredentialInstallStatusResultSchema',
    control.RelayDeviceCredentialInstallStatusResultMessageSchema
  ],
  ['DeviceCredentialInstallStatusResultSchema', DeviceCredentialInstallStatusResultSchema],
  ['DeviceResumeConfirmedSchema', control.RelayDeviceResumeConfirmedMessageSchema],
  ['DeviceResumeConfirmedSchema', DeviceResumeConfirmedSchema],
  [
    'RelayHelloSchema',
    phone.RelayPhoneHelloSchema,
    // Phones already released must read a refusal code that is added later.
    [
      {
        at: 'anyOf.0.properties.code',
        cloud: {
          anyOf: [4401, 4404, 4408, 4409, 4429, 4503].map((code) => ({
            type: 'number',
            const: code
          }))
        },
        app: int(4000, 4999)
      }
    ]
  ],
  [
    'RelayMovedSchema',
    phone.RelayMovedSchema,
    [{ at: 'properties.cellUrl.maxLength', cloud: 2048, app: undefined }]
  ],
  ['RegionCorrectionResponseSchema', RelayRegionCorrectionResponseSchema],
  [
    'RelayRegionCatalogResponseSchema',
    RelayRegionCatalogSchema,
    // Both also demand an exact https origin, compared below.
    [
      {
        at: 'properties.regions.items.properties.probeOrigins.items.format',
        cloud: 'uri',
        app: undefined
      }
    ]
  ]
]

describe('the relay contract and the copies of it in the app', () => {
  it.each(MESSAGES)('%s accepts the same message', (name, app, meantToDiffer = []) => {
    const [theirs, ours] = [shapeOf(schemaOf(name)), shapeOf(app)]
    const change = `change ${name} in cloud/packages/relay-contract and its copy in the app together`
    for (const { at, cloud: inCloud, app: inApp } of meantToDiffer) {
      expect({ cloud: take(theirs, at), app: take(ours, at) }, `${change}, or ${at} here`).toEqual({
        cloud: inCloud,
        app: inApp
      })
    }
    expect(ours, change).toEqual(theirs)
  })

  it('name the same codes, headers, regions and frames', () => {
    const { encodeRelayPhoneAuthHeader: _, ...phoneExports } = phone
    const headers = Object.entries(phoneExports).filter(([name]) => name.endsWith('_HEADER'))
    expect(headers).toHaveLength(7)
    const copies = {
      RELAY_CLOSE_CODE: closeCodes.MOBILE_RELAY_CLOSE_CODE,
      RELAY_PHONE_CLOSE_REASON: closeCodes.MOBILE_RELAY_PHONE_CLOSE_REASON,
      RELAY_HOST_CLOSE_REASON,
      RELAY_REGIONS,
      RELAY_CLIENT_KEEPALIVE_FRAME: control.RELAY_CLIENT_KEEPALIVE_FRAME,
      ...Object.fromEntries(headers)
    }
    for (const [name, ours] of Object.entries(copies)) {
      expect(ours, `change ${name} in cloud/packages/relay-contract and the app together`).toEqual(
        cloud[name]
      )
    }
    const answer: unknown = JSON.parse(String(cloud.RELAY_CLIENT_KEEPALIVE_ACK_FRAME))
    expect(control.RelayKeepaliveAckMessageSchema.safeParse(answer).success).toBe(true)
    expect(cloud.RELAY_PROTOCOL_LIMITS).toMatchObject({
      hostAttachDeadlineMs: control.RELAY_HOST_ATTACH_DEADLINE_MS
    })
  })

  // The relay may learn a capability first, so only the ones the desktop names must be known to it.
  it('name the same host capabilities', () => {
    const known = Object.entries(cloud)
      .filter(([name]) => name.startsWith('RELAY_HOST_CAPABILITY_'))
      .map(([, value]) => value)
    const [[header, value]] = Object.entries(control.RELAY_HOST_CAPABILITY_HEADERS)
    expect(header).toBe(cloud.RELAY_HOST_CAPABILITIES_HEADER)
    expect(known).toEqual(expect.arrayContaining(value.split(',')))
  })

  it('agree on what an exact https origin is', () => {
    const origins = {
      'https://relay.example': true,
      'https://relay.example:8443': true,
      'https://relay.example/': false,
      'https://relay.example:443': false,
      'https://Relay.example': false,
      'https://user@relay.example': false,
      'http://relay.example': false,
      'relay.example': false
    }
    const catalog = (origin: string) => ({
      v: 1,
      regions: [{ region: RELAY_REGIONS[0], probeOrigins: [origin] }]
    })
    const moved = (cellUrl: string) => ({ v: 1, cellUrl, assignmentEpoch: 1 })
    for (const [origin, exact] of Object.entries(origins)) {
      expect(isCanonicalHttpsOrigin(origin), origin).toBe(exact)
      expect(schemaOf('CanonicalHttpsOriginSchema').safeParse(origin).success, origin).toBe(exact)
      for (const schema of [
        RelayRegionCatalogSchema,
        schemaOf('RelayRegionCatalogResponseSchema')
      ]) {
        expect(schema.safeParse(catalog(origin)).success, origin).toBe(exact)
      }
      expect(schemaOf('RelayMovedSchema').safeParse(moved(origin)).success, origin).toBe(exact)
      const received = { type: 'relay-moved', ...moved(origin) }
      expect(phone.RelayMovedSchema.safeParse(received).success, origin).toBe(exact)
    }
  })

  it('the relay reads the hello the desktop writes', () => {
    const hello = {
      relayHostId: 'h'.repeat(16),
      assignmentEpoch: 3,
      hostPublicKeyB64: `${'A'.repeat(43)}=`,
      appVersion: '1.0.0'
    }
    for (const optional of [{}, { previousGeneration: 2, controlResumeSecret: 's'.repeat(43) }]) {
      const { type, ...sent } = JSON.parse(control.encodeRelayHostHello({ ...hello, ...optional }))
      expect(type).toBe('host-hello')
      expect(schemaOf('HostHelloSchema').parse(sent)).toEqual({ v: 1, ...hello, ...optional })
    }
  })

  it('the relay reads the requests the desktop writes', () => {
    const requests = new RelayControlRequests()
    const sent: Record<string, unknown>[] = []
    const send = (payload: Record<string, unknown>) => sent.push(payload)
    const hash = 'h'.repeat(43)
    const install = { relayDeviceId: 'device-1', newResumeTokenHash: hash }
    const answers = [
      requests.createInvite('1', 'device-1', send),
      requests.revokeDevice('2', 'device-1', send),
      requests.installCredential(
        '3',
        { ...install, authorization: { mode: 'relay-basis', basisConnId: 'conn-1' } },
        send
      ),
      requests.installCredential(
        '4',
        {
          ...install,
          expectedCurrentHash: hash,
          authorization: { mode: 'authenticated-direct', directAuthId: 'auth-1' }
        },
        send
      ),
      requests.credentialInstallStatus('5', 'device-1', send),
      requests.confirmResume('6', 'conn-1', send)
    ]
    requests.rejectAll(new Error('done'))
    void Promise.allSettled(answers)
    const readers = [
      'InviteCreateSchema',
      'DeviceRevokeSchema',
      'DeviceCredentialInstallSchema',
      'DeviceCredentialInstallSchema',
      'DeviceCredentialInstallStatusSchema',
      'DeviceResumeConfirmSchema'
    ]
    expect(sent).toHaveLength(readers.length)
    for (const [index, { type: _, ...message }] of sent.entries()) {
      expect(schemaOf(readers[index]).parse(message), readers[index]).toEqual(message)
    }
  })
})
