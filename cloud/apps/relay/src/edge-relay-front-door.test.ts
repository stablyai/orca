import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import type { EdgeAdmin, EdgeAssignBody } from './edge-admin-client.js'
import { edgeLocationHint } from './edge-admin-client.js'
import { edgeFrontDoorFor, parseEdgeControl, parseEdgeControlOver, type EdgeControlFlags } from './edge-relay-control.js'
import {
  EDGE_CELL_ID,
  EDGE_LOCKED_CALLS_MAX,
  EdgeAssignments,
  EdgeMoveBusyError,
  EdgeMoveDeferredError,
  type EdgeRelayConfig
} from './edge-relay.js'
import { edgeRoute } from './edge-relay-route.js'
import { EdgeAdminUnavailableError } from './edge-admin-client.js'

const EDGE_URL = 'https://edge.relay.example.test'
const DOOR = 'https://cn.relay.example.test'
const HOST = 'abcdefghijklmnop'
const OTHER = 'qrstuvwxyzABCDEF'

describe('director/edge.json frontDoor', () => {
  const parse = (flags: unknown) => parseEdgeControl({ v: 1, flags })

  it('parses a front door; countries are upper-cased like the exclusion lists', () => {
    expect(parse({ frontDoor: { url: DOOR, countries: ['cn'], hosts: [HOST] } })?.flags).toEqual({
      mode: 'on',
      frontDoor: { url: DOOR, countries: ['CN'], hosts: [HOST] }
    })
  })

  it('absent: the parsed flags have no frontDoor key at all', () => {
    expect(parse({ mode: 'on', rolloutPermille: 5 })?.flags).toEqual({ mode: 'on', rolloutPermille: 5 })
  })

  it('a bad frontDoor drops only that key (reported); the rest of the object applies', () => {
    for (const frontDoor of [
      { url: 'http://cn.relay.example.test' },
      { url: `${DOOR}/path` },
      { url: 'cn.relay.example.test' },
      { url: DOOR, countries: ['CHN'] },
      { url: DOOR, hosts: ['short'] },
      { url: DOOR, extra: true },
      { countries: ['CN'] },
      'yes',
      null
    ]) {
      expect(parse({ mode: 'off', regionExcludeCountries: { 'us-central1': ['cn'] }, frontDoor })).toEqual({
        flags: { mode: 'off', regionExcludeCountries: { 'us-central1': ['CN'] } },
        ignoredKeys: ['frontDoor']
      })
    }
    // Any other bad value still voids the whole object.
    expect(parse({ mode: 'sideways', frontDoor: { url: DOOR } })).toBeNull()
  })

  it('a bad frontDoor over a good one keeps the good one (reported), like a bad file keeps the last flags', () => {
    const previous: EdgeControlFlags = { mode: 'on', frontDoor: { url: DOOR, countries: ['CN'] } }
    expect(parseEdgeControlOver({ v: 1, flags: { mode: 'off', frontDoor: { url: 'http://typo' } } }, previous)).toEqual({
      flags: { mode: 'off', frontDoor: { url: DOOR, countries: ['CN'] } },
      ignoredKeys: ['frontDoor']
    })
    // Removing the key is not a bad value: the mapping goes.
    expect(parseEdgeControlOver({ v: 1, flags: { mode: 'on' } }, previous)).toEqual({ flags: { mode: 'on' }, ignoredKeys: [] })
    // A good value replaces it.
    expect(parseEdgeControlOver({ v: 1, flags: { frontDoor: { url: DOOR, hosts: [HOST] } } }, previous)?.flags.frontDoor).toEqual({
      url: DOOR,
      hosts: [HOST]
    })
  })

  it('frontDoor.countryPermille: an integer 0-1000; a bad one drops frontDoor like any bad frontDoor value', () => {
    expect(parse({ frontDoor: { url: DOOR, countries: ['cn'], countryPermille: 10 } })?.flags.frontDoor).toEqual({
      url: DOOR,
      countries: ['CN'],
      countryPermille: 10
    })
    for (const countryPermille of [0, 1000]) {
      expect(parse({ frontDoor: { url: DOOR, countryPermille } })?.flags.frontDoor).toEqual({ url: DOOR, countryPermille })
    }
    const previous: EdgeControlFlags = { mode: 'on', frontDoor: { url: DOOR, countries: ['CN'], countryPermille: 10 } }
    for (const countryPermille of [-1, 1001, 1.5, '10', null]) {
      const body = { v: 1, flags: { mode: 'on', rolloutPermille: 5, frontDoor: { url: DOOR, countries: ['CN'], countryPermille } } }
      expect(parseEdgeControl(body)).toEqual({ flags: { mode: 'on', rolloutPermille: 5 }, ignoredKeys: ['frontDoor'] })
      // Over a good one: the last applied frontDoor (with its countryPermille) stays.
      expect(parseEdgeControlOver(body, previous)).toEqual({
        flags: { mode: 'on', rolloutPermille: 5, frontDoor: previous.frontDoor },
        ignoredKeys: ['frontDoor']
      })
    }
  })

  it('frontDoor.countryPermilles: codes of `countries` to 0-1000; a bad one drops frontDoor like any bad frontDoor value', () => {
    const countries = ['CN', 'KR']
    expect(parse({ frontDoor: { url: DOOR, countries, countryPermilles: { kr: 0, ' CN ': 1000 } } })?.flags.frontDoor).toEqual({
      url: DOOR,
      countries,
      countryPermilles: { KR: 0, CN: 1000 }
    })
    expect(parse({ frontDoor: { url: DOOR, countries, countryPermilles: {} } })?.flags.frontDoor).toEqual({
      url: DOOR,
      countries,
      countryPermilles: {}
    })
    const many = Array.from({ length: 51 }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`)
    expect(parse({ frontDoor: { url: DOOR, countries: many.slice(0, 50), countryPermilles: Object.fromEntries(many.slice(0, 50).map((c) => [c, 1])) } })?.flags.frontDoor?.countryPermilles).toHaveProperty('AX', 1)
    const previous: EdgeControlFlags = { mode: 'on', frontDoor: { url: DOOR, countries, countryPermilles: { KR: 10 } } }
    for (const [label, door] of [
      ['a value under 0', { countries, countryPermilles: { KR: -1 } }],
      ['a value over 1000', { countries, countryPermilles: { KR: 1001 } }],
      ['a fraction', { countries, countryPermilles: { KR: 1.5 } }],
      ['a string value', { countries, countryPermilles: { KR: '10' } }],
      ['a null value', { countries, countryPermilles: { KR: null } }],
      ['a three-letter code', { countries, countryPermilles: { KOR: 10 } }],
      ['two keys for one code', { countries, countryPermilles: { kr: 10, KR: 20 } }],
      ['an array', { countries, countryPermilles: [10] }],
      ['null', { countries, countryPermilles: null }],
      ['over 50 entries', { countries: many, countryPermilles: Object.fromEntries(many.map((c) => [c, 1])) }]
    ] as const) {
      const body = { v: 1, flags: { mode: 'on', rolloutPermille: 5, frontDoor: { url: DOOR, ...door } } }
      expect(parseEdgeControl(body), label).toEqual({ flags: { mode: 'on', rolloutPermille: 5 }, ignoredKeys: ['frontDoor'] })
      expect(parseEdgeControlOver(body, previous), label).toEqual({
        flags: { mode: 'on', rolloutPermille: 5, frontDoor: previous.frontDoor },
        ignoredKeys: ['frontDoor']
      })
    }
  })

  it('frontDoor.countryPermilles: an entry for a country not in `countries` alone is dropped and reported', () => {
    const previous: EdgeControlFlags = { mode: 'on', frontDoor: { url: DOOR, countries: ['CN', 'KR'], countryPermilles: { KR: 10 } } }
    // KR just removed from countries, its entry left behind: CN keeps its door.
    const body = { v: 1, flags: { mode: 'on', frontDoor: { url: DOOR, countries: ['CN'], countryPermilles: { KR: 10, cn: 500 } } } }
    const applied = { flags: { mode: 'on', frontDoor: { url: DOOR, countries: ['CN'], countryPermilles: { CN: 500 } } }, ignoredKeys: ['frontDoor.countryPermilles'] }
    expect(parseEdgeControl(body)).toEqual(applied)
    expect(parseEdgeControlOver(body, previous)).toEqual(applied)
    // No countries at all: every entry is stale, the door still applies (by id here).
    expect(parseEdgeControl({ v: 1, flags: { frontDoor: { url: DOOR, hosts: [HOST], countryPermilles: { KR: 10 } } } })).toEqual({
      flags: { mode: 'on', frontDoor: { url: DOOR, hosts: [HOST], countryPermilles: {} } },
      ignoredKeys: ['frontDoor.countryPermilles']
    })
    // A stale entry next to a malformed one is still a bad frontDoor.
    const bad = { v: 1, flags: { mode: 'on', frontDoor: { url: DOOR, countries: ['CN'], countryPermilles: { KR: 10, CN: 1001 } } } }
    expect(parseEdgeControlOver(bad, previous)).toEqual({ flags: previous, ignoredKeys: ['frontDoor'] })
  })

  it('a trailing slash on the URL is the same origin', () => {
    expect(parse({ frontDoor: { url: `${DOOR}/`, hosts: [HOST] } })?.flags.frontDoor).toEqual({ url: DOOR, hosts: [HOST] })
  })

  it('an image without the key ignores it (reported as unknown), which keeps image rollback safe', () => {
    // What an older director does with the key: drop it, keep every other flag.
    const body = { v: 1, flags: { mode: 'on', rolloutPermille: 5, laterKey: { url: DOOR } } }
    expect(parseEdgeControl(body)).toEqual({ flags: { mode: 'on', rolloutPermille: 5 }, ignoredKeys: ['laterKey'] })
  })
})

describe('edgeFrontDoorFor', () => {
  const urls = new Set([DOOR])
  const flags = (frontDoor?: EdgeControlFlags['frontDoor'], extra: Partial<EdgeControlFlags> = {}): EdgeControlFlags => ({
    mode: 'on',
    ...(frontDoor ? { frontDoor } : {}),
    ...extra
  })

  it('maps by ask country or by host id; an unknown country only by host id', () => {
    const f = flags({ url: DOOR, countries: ['CN'], hosts: [HOST] })
    expect(edgeFrontDoorFor(f, urls, OTHER, 'us-central1', 'CN')).toEqual({ url: DOOR, byCountry: true })
    expect(edgeFrontDoorFor(f, urls, OTHER, 'us-central1', 'US')).toBeUndefined()
    expect(edgeFrontDoorFor(f, urls, OTHER, 'us-central1', null)).toBeUndefined()
    // Listed by id: mapped anywhere, but not by country (so not placed in apac).
    expect(edgeFrontDoorFor(f, urls, HOST, 'us-central1', null)).toEqual({ url: DOOR, byCountry: false })
    expect(edgeFrontDoorFor(f, urls, HOST, 'us-central1', 'US')).toEqual({ url: DOOR, byCountry: false })
    expect(edgeFrontDoorFor(f, urls, HOST, 'us-central1', 'CN')).toEqual({ url: DOOR, byCountry: true })
  })

  it('maps nobody without the flag, without the boot list, or for a URL not on it', () => {
    expect(edgeFrontDoorFor(flags(), urls, HOST, 'us-central1', 'CN')).toBeUndefined()
    const f = flags({ url: DOOR, countries: ['CN'], hosts: [HOST] })
    expect(edgeFrontDoorFor(f, undefined, HOST, 'us-central1', 'CN')).toBeUndefined()
    expect(edgeFrontDoorFor(f, new Set(['https://other.relay.example.test']), HOST, 'us-central1', 'CN')).toBeUndefined()
  })

  it('a region country exclusion wins over the country list, but not over a host listed by id', () => {
    const f = flags({ url: DOOR, countries: ['CN'], hosts: [HOST] }, { regionExcludeCountries: { 'us-central1': ['CN'] } })
    expect(edgeFrontDoorFor(f, urls, OTHER, 'us-central1', 'CN')).toBeUndefined()
    expect(edgeFrontDoorFor(f, urls, HOST, 'us-central1', 'CN')).toEqual({ url: DOOR, byCountry: true })
    const idOnly = flags({ url: DOOR, hosts: [HOST] }, { regionExcludeCountries: { 'us-central1': ['CN'] } })
    expect(edgeFrontDoorFor(idOnly, urls, HOST, 'us-central1', 'CN')).toEqual({ url: DOOR, byCountry: false })
    // Still only for a URL on the boot list.
    expect(edgeFrontDoorFor(idOnly, undefined, HOST, 'us-central1', 'CN')).toBeUndefined()
    // Another region's exclusion does not apply.
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', 'CN')).toEqual({ url: DOOR, byCountry: true })
    // Excluding unknown countries keeps an unknown-country host off unless it is listed by id.
    const unknown = flags({ url: DOOR, countries: ['CN'], hosts: [HOST] }, { regionExcludeUnknownCountry: { 'us-central1': true } })
    expect(edgeFrontDoorFor(unknown, urls, HOST, 'us-central1', null)).toEqual({ url: DOOR, byCountry: false })
    expect(edgeFrontDoorFor(unknown, urls, OTHER, 'us-central1', null)).toBeUndefined()
  })

  it('the country ramp maps an excluded country host under it to the door, by country', () => {
    const f = flags({ url: DOOR, countries: ['CN'] }, { regionExcludeCountries: { 'asia-east2': ['CN'] }, frontDoorCountryRolloutPermille: 100 })
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', 'CN', { bucketPermille: 99, regionalPermille: 1000 })).toEqual({ url: DOOR, byCountry: true })
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', 'CN', { bucketPermille: 100, regionalPermille: 1000 })).toBeUndefined()
    // The region's rollout caps the ramp, as for admission.
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', 'CN', { bucketPermille: 50, regionalPermille: 50 })).toBeUndefined()
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', 'CN', { bucketPermille: 50, regionalPermille: undefined })).toBeUndefined()
    // No position: no ramp, the exclusion wins.
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', 'CN')).toBeUndefined()
    expect(edgeFrontDoorFor(f, urls, OTHER, 'asia-east2', null, { bucketPermille: 0, regionalPermille: 1000 })).toBeUndefined()
  })

  it('frontDoor.countryPermille maps a country-only match by its bucket; hosts and the ramp ignore it', () => {
    const staged = (countryPermille?: number, extra: Partial<EdgeControlFlags> = {}) =>
      flags({ url: DOOR, countries: ['CN'], hosts: [HOST], ...(countryPermille === undefined ? {} : { countryPermille }) }, extra)
    const at = (bucketPermille: number) => ({ bucketPermille, regionalPermille: 1000 })
    // Absent: every country match, whatever its bucket, as before.
    expect(edgeFrontDoorFor(staged(), urls, OTHER, 'us-central1', 'CN', at(999))).toEqual({ url: DOOR, byCountry: true })
    expect(edgeFrontDoorFor(staged(), urls, OTHER, 'us-central1', 'CN')).toEqual({ url: DOOR, byCountry: true })
    // Present: only under it.
    expect(edgeFrontDoorFor(staged(10), urls, OTHER, 'us-central1', 'CN', at(9))).toEqual({ url: DOOR, byCountry: true })
    expect(edgeFrontDoorFor(staged(10), urls, OTHER, 'us-central1', 'CN', at(10))).toBeUndefined()
    expect(edgeFrontDoorFor(staged(0), urls, OTHER, 'us-central1', 'CN', at(0))).toBeUndefined()
    expect(edgeFrontDoorFor(staged(1000), urls, OTHER, 'us-central1', 'CN', at(999))).toEqual({ url: DOOR, byCountry: true })
    // No bucket to judge by: not mapped by country.
    expect(edgeFrontDoorFor(staged(1000), urls, OTHER, 'us-central1', 'CN')).toBeUndefined()
    // Other countries are untouched; a host listed by id is mapped whatever its bucket.
    expect(edgeFrontDoorFor(staged(10), urls, OTHER, 'us-central1', 'US', at(0))).toBeUndefined()
    expect(edgeFrontDoorFor(staged(0), urls, HOST, 'us-central1', 'CN', at(999))).toEqual({ url: DOOR, byCountry: true })
    expect(edgeFrontDoorFor(staged(0), urls, HOST, 'us-central1', 'US', at(999))).toEqual({ url: DOOR, byCountry: false })
    // An excluded country stays excluded; its ramp (frontDoorCountryRolloutPermille) alone admits
    // and maps it, so countryPermille never decides an excluded host's cohort.
    const excluded = { regionExcludeCountries: { 'asia-east2': ['CN'] }, frontDoorCountryRolloutPermille: 100 }
    expect(edgeFrontDoorFor(staged(0, excluded), urls, OTHER, 'asia-east2', 'CN', at(50))).toEqual({ url: DOOR, byCountry: true })
    expect(edgeFrontDoorFor(staged(1000, excluded), urls, OTHER, 'asia-east2', 'CN', at(100))).toBeUndefined()
    // Where the country is not excluded, the ramp key gates nothing and countryPermille decides.
    expect(edgeFrontDoorFor(staged(10, excluded), urls, OTHER, 'us-central1', 'CN', at(50))).toBeUndefined()
    expect(edgeFrontDoorFor(staged(10, excluded), urls, OTHER, 'us-central1', 'CN', at(5))).toEqual({ url: DOOR, byCountry: true })
  })

  it('frontDoor.countryPermilles stages a listed country instead of countryPermille; others keep countryPermille', () => {
    const at = (bucketPermille: number) => ({ bucketPermille, regionalPermille: 1000 })
    const door = (extra: Partial<NonNullable<EdgeControlFlags['frontDoor']>>, more: Partial<EdgeControlFlags> = {}) =>
      flags({ url: DOOR, countries: ['CN', 'KR'], hosts: [HOST], ...extra }, more)
    const mapped = (f: EdgeControlFlags, country: string, bucket: number, id = OTHER, region: 'us-central1' | 'asia-east2' = 'us-central1') =>
      edgeFrontDoorFor(f, urls, id, region, country, at(bucket))?.url === DOOR
    // KR at 0 maps nobody from KR, while CN at its full rollout maps everyone.
    const krOff = door({ countryPermille: 1000, countryPermilles: { KR: 0 } })
    for (const bucket of [0, 500, 999]) {
      expect(mapped(krOff, 'KR', bucket)).toBe(false)
      expect(mapped(krOff, 'CN', bucket)).toBe(true)
    }
    // The same through the map alone, with no shared countryPermille.
    const both = door({ countryPermilles: { KR: 0, CN: 1000 } })
    expect(mapped(both, 'KR', 0)).toBe(false)
    expect(mapped(both, 'CN', 999)).toBe(true)
    // KR at 500 maps by the cohort bucket; CN without an entry and no countryPermille maps all.
    const krHalf = door({ countryPermilles: { KR: 500 } })
    expect(mapped(krHalf, 'KR', 499)).toBe(true)
    expect(mapped(krHalf, 'KR', 500)).toBe(false)
    expect(mapped(krHalf, 'CN', 999)).toBe(true)
    // An entry above the shared value wins for its country only.
    const krAbove = door({ countryPermille: 10, countryPermilles: { KR: 500 } })
    expect(mapped(krAbove, 'KR', 100)).toBe(true)
    expect(mapped(krAbove, 'CN', 100)).toBe(false)
    expect(mapped(krAbove, 'CN', 9)).toBe(true)
    // No bucket to judge by: a staged country is not mapped, an unstaged one still is.
    expect(edgeFrontDoorFor(krHalf, urls, OTHER, 'us-central1', 'KR')).toBeUndefined()
    expect(edgeFrontDoorFor(krHalf, urls, OTHER, 'us-central1', 'CN')).toEqual({ url: DOOR, byCountry: true })
    // Absent map, or an empty one: exactly countryPermille.
    for (const f of [door({ countryPermille: 10 }), door({ countryPermille: 10, countryPermilles: {} })]) {
      expect(mapped(f, 'KR', 9)).toBe(true)
      expect(mapped(f, 'KR', 10)).toBe(false)
      expect(mapped(f, 'CN', 10)).toBe(false)
    }
    // A host listed by id ignores it.
    expect(edgeFrontDoorFor(krOff, urls, HOST, 'us-central1', 'KR', at(999))).toEqual({ url: DOOR, byCountry: true })
    // An excluded country is the ramp's alone (frontDoorCountryRolloutPermille), as with countryPermille.
    const excluded = { regionExcludeCountries: { 'asia-east2': ['KR'] }, frontDoorCountryRolloutPermille: 100 }
    expect(mapped(door({ countryPermilles: { KR: 0 } }, excluded), 'KR', 50, OTHER, 'asia-east2')).toBe(true)
    expect(mapped(door({ countryPermilles: { KR: 1000 } }, excluded), 'KR', 100, OTHER, 'asia-east2')).toBe(false)
  })

  it('edgeRoute answers a ramped host the door and an unramped one nothing', () => {
    const excludedRamp = (frontDoorCountryRolloutPermille: number): EdgeControlFlags =>
      flags(
        { url: DOOR, countries: ['CN'] },
        {
          regionRolloutPermille: { 'asia-east2': 1000 },
          regionExcludeCountries: { 'asia-east2': ['CN'] },
          frontDoorCountryRolloutPermille
        }
      )
    const routeConfig = (f: EdgeControlFlags): EdgeRelayConfig => ({
      cellUrl: EDGE_URL,
      rolloutPercent: 0,
      allowHosts: new Set(),
      denyHosts: new Set(),
      regions: new Set(['asia-east2']),
      frontDoorUrls: urls,
      control: () => f
    })
    const ask = { reconnect: true }
    expect(edgeRoute(routeConfig(excludedRamp(1000)), OTHER, 'asia-east2', 'CN', ask)).toEqual({ frontDoor: DOOR, byCountry: true, switchable: true })
    expect(edgeRoute(routeConfig(excludedRamp(0)), OTHER, 'asia-east2', 'CN', ask)).toEqual({ switchable: true })
    // A regionless ask is routed as the default region, which excludes nothing here: mapped by
    // country, as before the ramp (the cohort decides whether it is on the edge at all).
    expect(edgeRoute(routeConfig(excludedRamp(0)), OTHER, undefined, 'CN', ask)).toEqual({ frontDoor: DOOR, byCountry: true, switchable: true })
  })

  it('the location hint is apac through a front door, else unchanged', () => {
    expect(edgeLocationHint('us-central1', true)).toBe('apac')
    expect(edgeLocationHint('us-central1')).toBe('enam')
    expect(edgeLocationHint('asia-east2')).toBe('apac')
    expect(edgeLocationHint(undefined)).toBe('enam')
  })
})

describe('EdgeAssignments with front doors', () => {
  const databases: RelayDatabase[] = []
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const database of databases.splice(0)) { await database.close() }
  })
  const identity = { userId: 'user-1', relayHostId: HOST }

  async function setup(frontDoorUrls?: ReadonlySet<string>, fail?: { next: boolean }) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const database = await openInMemoryRelayDatabase()
    databases.push(database)
    const pushes: EdgeAssignBody[] = []
    const admin = {
      assign: async (body: EdgeAssignBody) => {
        pushes.push(body)
        if (fail?.next) { throw new EdgeAdminUnavailableError('status_503') }
        return { outcome: 'applied' as const, assignmentEpoch: body.assignmentEpoch }
      }
    } as unknown as EdgeAdmin
    const config: EdgeRelayConfig = {
      cellUrl: EDGE_URL,
      rolloutPercent: 0,
      allowHosts: new Set(),
      denyHosts: new Set(),
      regions: new Set(['us-central1']),
      control: () => ({ mode: 'on' }),
      ...(frontDoorUrls ? { frontDoorUrls } : {})
    }
    const edge = new EdgeAssignments(database, config, () => 1_000, admin)
    await edge.ensureEdgeCell()
    const recordedUrl = async () =>
      (await database.query(`SELECT cell_url FROM relay_edge_host_regions WHERE relay_host_id = ?`, [HOST]))[0]?.cell_url
    return { database, edge, pushes, recordedUrl }
  }

  it('no boot list: answers, pushes and records exactly as before, whatever the route says', async () => {
    const { edge, pushes, recordedUrl } = await setup()
    const first = await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })
    const again = await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })
    expect([first.cellUrl, again.cellUrl]).toEqual([EDGE_URL, EDGE_URL])
    expect([first.assignmentEpoch, again.assignmentEpoch]).toEqual([1, 1])
    expect(pushes.map((p) => p.locationHint)).toEqual(['enam'])
    expect(await recordedUrl()).toBeNull()
    expect((await edge.edgeAssignment(identity))?.cellUrl).toBe(EDGE_URL)
  })

  it('a first move through the front door answers it, places the object in apac and records it for phones', async () => {
    const { edge, pushes, recordedUrl } = await setup(new Set([DOOR]))
    const moved = await edge.moveToEdge(identity, 3, 'us-central1', { frontDoor: DOOR, byCountry: true, switchable: false })
    expect(moved).toMatchObject({ cellId: EDGE_CELL_ID, cellUrl: DOOR, assignmentEpoch: 4 })
    expect(pushes).toHaveLength(1)
    expect(pushes[0]).toMatchObject({ assignmentEpoch: 4, locationHint: 'apac' })
    expect(pushes[0]!.devices).toEqual([])
    expect(await recordedUrl()).toBe(DOOR)
    expect(await edge.edgeAssignment(identity)).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 4 })
  })

  it('a host already on the edge switches only on a reconnect ask, at a newer epoch, pushed without devices', async () => {
    const { edge, pushes, recordedUrl } = await setup(new Set([DOOR]))
    await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })
    expect(pushes).toHaveLength(1)
    // Mapped now, but not reconnecting: sticky, same epoch, no push.
    const kept = await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })
    expect(kept).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(pushes).toHaveLength(1)
    // Reconnecting: switch.
    const switched = await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })
    expect(switched).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
    expect(pushes).toHaveLength(2)
    expect(pushes[1]).toMatchObject({ assignmentEpoch: 2, cellId: EDGE_CELL_ID })
    expect('devices' in pushes[1]!).toBe(false)
    expect(await recordedUrl()).toBe(DOOR)
    // Re-asks keep it, with no further epoch.
    const again = await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })
    expect(again).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
    expect(pushes).toHaveLength(2)
    // Flag removed (rollback): kept until the next reconnect, then back to the edge at a newer epoch.
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: true })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 3 })
    expect(await recordedUrl()).toBeNull()
    expect((await edge.edgeAssignment(identity))?.cellUrl).toBe(EDGE_URL)
  })

  it('a recorded front door dropped from the boot list is answered as the edge URL', async () => {
    const { database, edge } = await setup(new Set([DOOR]))
    await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })
    await database.query(`UPDATE relay_edge_host_regions SET cell_url = 'https://gone.relay.example.test'`)
    expect((await edge.edgeAssignment(identity))?.cellUrl).toBe(EDGE_URL)
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
  })

  it('a move off a cell through the front door mints above the cell epoch and records it', async () => {
    const { database, edge, pushes, recordedUrl } = await setup(new Set([DOOR]))
    await database.query(
      `INSERT INTO relay_assignments
       (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
        reserved_controls, reserved_splices, reserved_invites, pending_installs, pending_confirmations, migration_leases)
       VALUES (?, ?, 'us-c1', 7, 0, 0, 0, 0, 0, 0, 0, 0)`,
      [identity.userId, identity.relayHostId]
    )
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })).toMatchObject({
      cellUrl: DOOR,
      assignmentEpoch: 8
    })
    expect(pushes[0]!.devices).toEqual([])
    expect(await recordedUrl()).toBe(DOOR)
  })

  it('an older director (no route argument) keeps answering the edge URL and leaves the record alone', async () => {
    const { edge, recordedUrl } = await setup(new Set([DOOR]))
    await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })
    // The pre-front-door path: same epoch, its own URL, record untouched.
    expect(await edge.moveToEdge(identity, 0, 'us-central1')).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(await recordedUrl()).toBe(DOOR)
  })

  it('a host listed only by id keeps the location hint of its region', async () => {
    const { edge, pushes } = await setup(new Set([DOOR]))
    await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, byCountry: false, switchable: false })
    expect(pushes[0]!.locationHint).toBe('enam')
  })

  // A fake edge object: epochs only move forward; `landThenFail` applies the push, then the
  // director sees a timeout; `down` refuses to answer at all.
  async function withFakeEdge() {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const database = await openInMemoryRelayDatabase()
    databases.push(database)
    const edgeState = { epoch: 0, landThenFail: false, down: false }
    const pushes: EdgeAssignBody[] = []
    const admin = {
      assign: async (body: EdgeAssignBody) => {
        pushes.push(body)
        if (edgeState.down) { throw new EdgeAdminUnavailableError('timeout') }
        if (body.assignmentEpoch < edgeState.epoch) {
          return { outcome: 'stale' as const, assignmentEpoch: edgeState.epoch }
        }
        const outcome = body.assignmentEpoch === edgeState.epoch ? ('unchanged' as const) : ('applied' as const)
        edgeState.epoch = body.assignmentEpoch
        if (edgeState.landThenFail) { throw new EdgeAdminUnavailableError('timeout') }
        return { outcome, assignmentEpoch: body.assignmentEpoch }
      }
    } as unknown as EdgeAdmin
    const edge = new EdgeAssignments(
      database,
      { cellUrl: EDGE_URL, frontDoorUrls: new Set([DOOR]), rolloutPercent: 0, allowHosts: new Set(), denyHosts: new Set(), regions: new Set(['us-central1']) },
      () => 1_000,
      admin
    )
    await edge.ensureEdgeCell()
    const rowEpoch = async () => Number((await database.query(`SELECT assignment_epoch FROM relay_assignments`))[0]!.assignment_epoch)
    return { database, edge, edgeState, pushes, rowEpoch }
  }

  it('timeout-but-landed switch, then a restart-shaped ask: the host connects at the epoch the edge holds', async () => {
    const { edge, edgeState, rowEpoch } = await withFakeEdge()
    await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })
    expect(edgeState.epoch).toBe(1)
    edgeState.landThenFail = true
    await expect(edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })).rejects.toBeInstanceOf(
      EdgeMoveBusyError
    )
    // The edge holds 2; the director row is still 1, with the switch pending.
    expect([edgeState.epoch, await rowEpoch()]).toEqual([2, 1])
    edgeState.landThenFail = false
    // App restart / broker retry: reconnect with issue-window, i.e. not switchable. It still
    // completes the pending switch first, so the answer matches the edge (a hello at 2 verifies).
    const answered = await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })
    expect(answered).toMatchObject({ cellId: EDGE_CELL_ID, cellUrl: DOOR, assignmentEpoch: 2 })
    expect([edgeState.epoch, await rowEpoch()]).toEqual([2, 2])
    expect(await edge.edgeAssignment(identity)).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
    // Done: later asks are ordinary (sticky, no push).
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })).toMatchObject({
      cellUrl: DOOR,
      assignmentEpoch: 2
    })
  })

  it('a pending switch is completed even after the flag stopped mapping the host, then moves back on reconnect', async () => {
    const { edge, edgeState, rowEpoch } = await withFakeEdge()
    await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })
    edgeState.landThenFail = true
    await expect(edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })).rejects.toBeInstanceOf(
      EdgeMoveBusyError
    )
    // Still unreachable: every ask, of any shape, stays busy rather than answer 1.
    edgeState.landThenFail = false
    edgeState.down = true
    await expect(edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })).rejects.toBeInstanceOf(EdgeMoveBusyError)
    edgeState.down = false
    // Flag removed meanwhile: the pending epoch is finished first (director and edge agree at 2)...
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
    // ...and the next real reconnect moves it back to the edge URL at 3.
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: true })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 3 })
    expect([edgeState.epoch, await rowEpoch()]).toEqual([3, 3])
  })

  it('a switch whose push never left this director (push cap) is busy, and completes on the next ask', async () => {
    const { edge, edgeState, pushes, rowEpoch } = await withFakeEdge()
    await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })
    ;(edge as unknown as { lockedCalls: number }).lockedCalls = EDGE_LOCKED_CALLS_MAX
    await expect(edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })).rejects.toBeInstanceOf(
      EdgeMoveBusyError
    )
    expect(pushes).toHaveLength(1)
    ;(edge as unknown as { lockedCalls: number }).lockedCalls = 0
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })).toMatchObject({
      cellUrl: DOOR,
      assignmentEpoch: 2
    })
    expect([edgeState.epoch, await rowEpoch()]).toEqual([2, 2])
  })

  it('a switch that finds nothing pending to finish (another director moved the row) answers busy, not 500', async () => {
    const { database, edge, pushes } = await withFakeEdge()
    await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })
    // Another director, on another edge.json generation, bumps the row to 2 between this one's
    // intent and its pending write: the pending write finds the row at 2 and writes nothing.
    const real = (edge as unknown as { recordPendingSwitch: (...args: unknown[]) => Promise<void> }).recordPendingSwitch.bind(edge)
    ;(edge as unknown as { recordPendingSwitch: (...args: unknown[]) => Promise<void> }).recordPendingSwitch = async (...args) => {
      await database.query(`UPDATE relay_assignments SET assignment_epoch = 2`)
      await real(...args)
    }
    await expect(edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })).rejects.toBeInstanceOf(
      EdgeMoveBusyError
    )
    expect(pushes).toHaveLength(1)
  })

  it('a first move whose push fails is still deferred as before (the host is not on the edge yet)', async () => {
    const { edge, edgeState } = await withFakeEdge()
    edgeState.down = true
    await expect(edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: true })).rejects.toBeInstanceOf(
      EdgeMoveDeferredError
    )
  })

  it('a pending switch left behind by a host that moved off and back is cleared, not completed', async () => {
    const { database, edge, edgeState, rowEpoch } = await withFakeEdge()
    await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })
    await database.query(`UPDATE relay_edge_host_regions SET pending_epoch = 1, pending_cell_url = ?`, [DOOR])
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: false })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(await rowEpoch()).toBe(1)
    expect((await database.query(`SELECT pending_epoch FROM relay_edge_host_regions`))[0]!.pending_epoch).toBeNull()
    expect(edgeState.epoch).toBe(1)
  })

  it('a recorded front door dropped from the boot list causes no epoch bump, and the record is cleared', async () => {
    const { database, edge, pushes, recordedUrl } = await setup(new Set([DOOR]))
    await edge.moveToEdge(identity, 0, 'us-central1', { frontDoor: DOOR, switchable: false })
    await database.query(`UPDATE relay_edge_host_regions SET cell_url = 'https://gone.relay.example.test'`)
    expect(await edge.moveToEdge(identity, 0, 'us-central1', { switchable: true })).toMatchObject({
      cellUrl: EDGE_URL,
      assignmentEpoch: 1
    })
    expect(pushes).toHaveLength(1)
    expect(await recordedUrl()).toBeNull()
  })
})

describe('edgeRoute (which asks may switch)', () => {
  const base: EdgeRelayConfig = {
    cellUrl: EDGE_URL,
    rolloutPercent: 0,
    allowHosts: new Set(),
    denyHosts: new Set(),
    regions: new Set(['us-central1']),
    control: () => ({ mode: 'on', frontDoor: { url: DOOR, countries: ['CN'] } })
  }

  it('is absent without the boot list', () => {
    expect(edgeRoute(base, HOST, 'us-central1', 'CN', { reconnect: true })).toBeUndefined()
  })

  it('switches only on reconnect without regionCorrection (the desktop drain path)', () => {
    const config = { ...base, frontDoorUrls: new Set([DOOR]) }
    expect(edgeRoute(config, HOST, 'us-central1', 'CN', { reconnect: true })).toEqual({
      frontDoor: DOOR,
      byCountry: true,
      switchable: true
    })
    // The hourly region refresh (and the initial open), both issue-window while connected.
    expect(edgeRoute(config, HOST, 'us-central1', 'CN', { reconnect: true, regionCorrection: { v: 1, action: 'issue-window' } })?.switchable).toBe(false)
    expect(edgeRoute(config, HOST, 'us-central1', 'CN', {})?.switchable).toBe(false)
    expect(edgeRoute(config, HOST, 'us-central1', 'US', { reconnect: true })).toEqual({ switchable: true })
    // No region asked: the default region's exclusion applies.
    const excluded = {
      ...config,
      control: () => ({ mode: 'on' as const, frontDoor: { url: DOOR, countries: ['CN'] }, regionExcludeCountries: { 'us-central1': ['CN'] } })
    }
    expect(edgeRoute(excluded, HOST, undefined, 'CN', { reconnect: true })).toEqual({ switchable: true })
  })
})
