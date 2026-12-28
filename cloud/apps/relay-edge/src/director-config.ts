// Edge-native director (dark): the
// Worker answers the director's client-facing endpoints from the host's own object, but only for
// requests whose dialled hostname is DIRECTOR_HOSTNAME. Unset (every environment today): null, and
// the Worker routes exactly as it does without this file.
//   DIRECTOR_HOSTNAME              the director hostname this Worker answers for (e.g. a test host)
//   DIRECTOR_HOSTNAME_ALIASES      optional, comma-separated hostnames also answered as the director;
//                                  only /v1/regions differs by the host dialled (its probe origins
//                                  are under that host). An entry that is not a hostname, or is the
//                                  edge's or front door's, is reported and ignored; the rest and
//                                  DIRECTOR_HOSTNAME keep answering.
//   DIRECTOR_EDGE_URL              the edge's public origin handed to hosts and phones
//   DIRECTOR_FRONT_DOOR_URL        optional: the front door origin for the countries below
//   DIRECTOR_FRONT_DOOR_COUNTRIES  optional, comma-separated ISO codes (default 'CN'; empty: no
//                                  country is mapped, only DIRECTOR_FRONT_DOOR_HOSTS)
//   DIRECTOR_FRONT_DOOR_AUTH       optional, 'on' or 'off' (default): with 'on', an assign answered
//                                  with the front door carries authOrigin = the front door, for an
//                                  ask carrying front-door-auth-v1 (as the legacy director's
//                                  director/edge.json frontDoorAuth). Set it only where the front
//                                  door also serves the token endpoints. Any other value is
//                                  reported and treated as 'off'; the endpoints stay on.
//   DIRECTOR_FRONT_DOOR_HOSTS      optional (a Worker secret: host ids are never committed): host ids
//                                  (comma, semicolon or whitespace separated, or a JSON array of
//                                  strings; each 16 of [A-Za-z0-9_-], at most 300: the 5 KB secret
//                                  size bounds it) answered the front door whatever their country, as the
//                                  legacy director's director/edge.json frontDoor.hosts: an
//                                  operator's rescue for a host whose network blocks the edge but
//                                  reaches the front door. Listed by id is not listed by country:
//                                  its object is not forced into apac (directorLocationHint). Only
//                                  with DIRECTOR_FRONT_DOOR_URL. A bad entry is reported and left
//                                  out (the rest stay listed: a wrongly listed host still reaches
//                                  the edge through the front door, a dropped one may not); over
//                                  300, the first 300 are kept. Never turns the endpoints off, and
//                                  the ids are never logged or put in a metric.
//   DIRECTOR_ALTERNATES            optional, 'off' (default), 'listed' or 'country': which hosts get
//                                  AssignmentResponse.alternateCellUrls, for an ask carrying
//                                  origin-alternates-v1 (as the legacy director's edge.json
//                                  alternates): 'listed', a host DIRECTOR_FRONT_DOOR_HOSTS lists;
//                                  'country', any host the front door maps (by id or by country)
//                                  and any host answered with the front door. Any other value is
//                                  reported and treated as 'off'.
//   DIRECTOR_TAKE_BACK             optional, '1' only once the legacy director places no host: a
//                                  host whose row still names another cell is then taken back
//                                  (director-assign.ts), and the legacy director's assign, export
//                                  and drain calls are refused (host-relay/host-admin.ts), so a legacy writer
//                                  still running cannot undo a take-back. Set it only once
//                                  /v1/assign is served here: a desktop still asking the legacy
//                                  director would be re-placed on a cell. Anything else: never.
// A set but malformed setup leaves the endpoints off and reports why (never thrown).
import { RELAY_REGIONS, type RelayRegion } from '../../../packages/relay-contract/src/relay-regions'
import type { Env } from './env'
import { metric } from './metrics'

export type DirectorConfig = {
  hostname: string
  aliases: readonly string[]
  edgeUrl: string
  frontDoorUrl: string | null
  frontDoorCountries: readonly string[]
  frontDoorAuth: boolean
  // Host ids answered the front door whatever their country (empty without a front door).
  frontDoorHosts: ReadonlySet<string>
  alternates: DirectorAlternates
  takeBack: boolean
}

export type DirectorAlternates = 'off' | 'listed' | 'country'
const ALTERNATES: readonly string[] = ['off', 'listed', 'country'] satisfies DirectorAlternates[]
// As the legacy director's frontDoor.hosts schema.
const FRONT_DOOR_HOST_ID = /^[A-Za-z0-9_-]{16}$/
// The platform caps a secret's value at 5 KB: about 300 ids comma separated (17 bytes each), about
// 270 as a JSON array (19 each). The cap is that bound, made explicit (the legacy flag allows 1000).
export const FRONT_DOOR_HOSTS_MAX = 300

function isAlternates(value: string): value is DirectorAlternates {
  return ALTERNATES.includes(value)
}

// What the client dialled: a trusted ingress hop's origin, else the Worker's own URL.
export function dialledHostname(request: Request, ingress: { origin: string } | null): string {
  return new URL(ingress?.origin ?? request.url).hostname.toLowerCase()
}

const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const COUNTRY = /^[A-Z]{2}$/
const configs = new WeakMap<object, DirectorConfig | null>()
// Mirrors relay-contract RELAY_HOST_CAPABILITIES_HEADER / RELAY_HOST_CAPABILITY_FRONT_DOOR_AUTH.
export const HOST_CAPABILITIES_HEADER = 'x-orca-host-capabilities'
const FRONT_DOOR_AUTH_CAPABILITY = 'front-door-auth-v1'
// Mirrors relay-contract RELAY_HOST_CAPABILITY_ORIGIN_ALTERNATES.
const ORIGIN_ALTERNATES_CAPABILITY = 'origin-alternates-v1'

// As the legacy director's parseRelayHostCapabilities: trimmed tokens of 1..64 chars, the first 16.
export function parseHostCapabilities(header: string | null): ReadonlySet<string> {
  return new Set(
    (header ?? '')
      .split(',')
      .map((token) => token.trim())
      .filter((token) => token.length > 0 && token.length <= 64)
      .slice(0, 16)
  )
}

function canonicalHttpsOrigin(value: string | undefined): string | null {
  if (!value || !URL.canParse(value)) {
    return null
  }
  const url = new URL(value)
  return url.protocol === 'https:' && url.origin === value ? value : null
}

const DIRECTOR_VARS = [
  'DIRECTOR_HOSTNAME',
  'DIRECTOR_HOSTNAME_ALIASES',
  'DIRECTOR_EDGE_URL',
  'DIRECTOR_FRONT_DOOR_URL',
  'DIRECTOR_FRONT_DOOR_COUNTRIES',
  'DIRECTOR_FRONT_DOOR_AUTH',
  'DIRECTOR_FRONT_DOOR_HOSTS',
  'DIRECTOR_ALTERNATES',
  'DIRECTOR_TAKE_BACK'
] as const satisfies readonly (keyof Env)[]
type DirectorVar = (typeof DIRECTOR_VARS)[number]

// Bindings are typed as strings but are whatever was deployed (a JSON var is an object or array).
// A non-string one is reported and treated as unset, so parsing never throws: directorConfig runs
// on every request, and a throw would fail the whole Worker.
function textVars(env: Partial<Record<DirectorVar, unknown>>): {
  vars: Partial<Record<DirectorVar, string>>
  notText: string[]
} {
  const vars: Partial<Record<DirectorVar, string>> = {}
  const notText: string[] = []
  for (const key of DIRECTOR_VARS) {
    const value = env[key]
    if (typeof value === 'string') {
      vars[key] = value
    } else if (value !== undefined && value !== null) {
      notText.push(`${key.toLowerCase()}_not_text`)
    }
  }
  return { vars, notText }
}

// DIRECTOR_FRONT_DOOR_HOSTS entries: ids never contain these, so commas, semicolons, whitespace,
// quotes and brackets all separate. A JSON array of strings (["id1","id2"]) and a value pasted
// with its surrounding quotes therefore read as the plain list.
const FRONT_DOOR_HOSTS_SEPARATORS = /[\s,;"'[\]]+/

export function parseDirectorConfig(input: Partial<Record<DirectorVar, unknown>>): {
  config: DirectorConfig | null
  problems: string[]
} {
  const { vars: env, notText } = textVars(input)
  const hostname = env.DIRECTOR_HOSTNAME?.trim().toLowerCase() ?? ''
  if (!hostname) {
    return { config: null, problems: notText }
  }
  const edgeUrl = canonicalHttpsOrigin(env.DIRECTOR_EDGE_URL?.trim())
  const frontDoorRaw = env.DIRECTOR_FRONT_DOOR_URL?.trim()
  const frontDoorUrl = frontDoorRaw ? canonicalHttpsOrigin(frontDoorRaw) : null
  const countries = (env.DIRECTOR_FRONT_DOOR_COUNTRIES ?? 'CN')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
  const frontDoorAuthRaw = env.DIRECTOR_FRONT_DOOR_AUTH?.trim() ?? ''
  const takeBackRaw = env.DIRECTOR_TAKE_BACK?.trim() ?? ''
  const alternatesRaw = env.DIRECTOR_ALTERNATES?.trim() ?? ''
  const hostsRaw = (env.DIRECTOR_FRONT_DOOR_HOSTS ?? '')
    .split(FRONT_DOOR_HOSTS_SEPARATORS)
    .filter(Boolean)
  const hostsValid = [...new Set(hostsRaw.filter((id) => FRONT_DOOR_HOST_ID.test(id)))]
  const problems = [
    HOSTNAME.test(hostname) ? '' : 'hostname_invalid',
    edgeUrl ? '' : 'edge_url_invalid',
    frontDoorRaw && !frontDoorUrl ? 'front_door_url_invalid' : '',
    countries.every((c) => COUNTRY.test(c)) ? '' : 'countries_invalid',
    ['', '0', '1'].includes(takeBackRaw) ? '' : 'take_back_invalid',
    // Handing out the director's own hostname as a cell would loop the client back here.
    [edgeUrl, frontDoorUrl].some((u) => u !== null && new URL(u).hostname === hostname)
      ? 'cell_url_is_director'
      : '',
    // The front door is told apart from the edge by its URL (directorLocationHint).
    frontDoorUrl !== null && frontDoorUrl === edgeUrl ? 'front_door_is_edge' : ''
  ].filter(Boolean)
  // A bad DIRECTOR_FRONT_DOOR_AUTH only turns authOrigin off: the endpoints (/v1/regions is live) keep answering.
  // A bad alias is only left out: DIRECTOR_HOSTNAME and the other aliases keep answering. An alias
  // that is a cell's hostname would take that cell's requests (and loop its clients back here).
  const cellHosts = [edgeUrl, frontDoorUrl].flatMap((u) =>
    u === null ? [] : [new URL(u).hostname]
  )
  const aliasesRaw = (env.DIRECTOR_HOSTNAME_ALIASES ?? '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
  const aliasOk = (alias: string) => HOSTNAME.test(alias) && !cellHosts.includes(alias)
  const aliases = [...new Set(aliasesRaw.filter((alias) => aliasOk(alias) && alias !== hostname))]
  const soft = [
    ['', 'off', 'on'].includes(frontDoorAuthRaw) ? '' : 'front_door_auth_invalid',
    aliasesRaw.every(aliasOk) ? '' : 'hostname_aliases_invalid',
    // A bad host id is only left out; the ids are never logged (the value is a secret).
    hostsRaw.every((id) => FRONT_DOOR_HOST_ID.test(id)) ? '' : 'front_door_hosts_invalid',
    hostsValid.length > FRONT_DOOR_HOSTS_MAX ? 'front_door_hosts_too_many' : '',
    hostsRaw.length > 0 && !frontDoorUrl ? 'front_door_hosts_without_front_door' : '',
    alternatesRaw === '' || isAlternates(alternatesRaw) ? '' : 'alternates_invalid'
  ].filter(Boolean)
  const frontDoorHosts: ReadonlySet<string> = new Set(
    frontDoorUrl ? hostsValid.slice(0, FRONT_DOOR_HOSTS_MAX) : []
  )
  const alternates: DirectorAlternates = isAlternates(alternatesRaw) ? alternatesRaw : 'off'
  if (problems.length > 0 || !edgeUrl) {
    return { config: null, problems: [...notText, ...problems, ...soft] }
  }
  return {
    config: {
      hostname,
      aliases,
      edgeUrl,
      frontDoorUrl,
      frontDoorCountries: countries,
      frontDoorAuth: frontDoorAuthRaw === 'on',
      frontDoorHosts,
      alternates,
      takeBack: takeBackRaw === '1'
    },
    problems: [...notText, ...soft]
  }
}

// Validated once per isolate, like edgeConfig.
export function directorConfig(env: Env): DirectorConfig | null {
  if (!env.DIRECTOR_HOSTNAME) {
    return null
  }
  const cached = configs.get(env)
  if (cached !== undefined) {
    return cached
  }
  const { config, problems } = parseDirectorConfig(env)
  configs.set(env, config)
  if (problems.length > 0) {
    console.error(JSON.stringify({ event: 'relay_edge_director_config_invalid', problems }))
    for (const problem of problems) {
      metric(env, 'director', 1, `config:${problem}`)
    }
  }
  return config
}

// Front door routing: the front door for a host DIRECTOR_FRONT_DOOR_HOSTS lists, or for an ask
// from one of its countries; undefined for the edge. `byCountry`: the ask's country matched (not
// only the id), as the legacy director's edgeFrontDoorFor. The country is the trusted ingress hop's
// client country, else the platform's (request.cf) for a direct request.
export function directorFrontDoorFor(
  config: DirectorConfig,
  relayHostId: string,
  country: string | undefined
): { url: string; byCountry: boolean } | undefined {
  if (!config.frontDoorUrl) {
    return undefined
  }
  const byCountry =
    country !== undefined && config.frontDoorCountries.includes(country.toUpperCase())
  return byCountry || config.frontDoorHosts.has(relayHostId)
    ? { url: config.frontDoorUrl, byCountry }
    : undefined
}

export function directorCellUrl(
  config: DirectorConfig,
  relayHostId: string,
  country: string | undefined
): string {
  return directorFrontDoorFor(config, relayHostId, country)?.url ?? config.edgeUrl
}

// Resolve and the invite move answer the URL this endpoint last handed the host. For a row a
// legacy push left (no URL recorded) they answer the edge URL, listed or not: what the push placed.
// A phone moves only to a strictly newer epoch, so a same-epoch answer naming another URL is one
// it cannot take; only an assign changes the host's URL (directorFrontDoorFor), and the URL it
// records is what these answer from then on.

// AssignmentResponse.authOrigin, as the legacy director's edgeAuthOrigin (cloud/apps/relay/src/
// edge-relay-route.ts): only for an ask carrying front-door-auth-v1, only with
// DIRECTOR_FRONT_DOOR_AUTH on, and only for an answer whose cellUrl is the front door; its value is
// that cellUrl. Anyone else gets no key (shipped desktops parse the answer strictly).
export function directorAuthOrigin(
  config: DirectorConfig,
  capabilities: ReadonlySet<string>,
  cellUrl: string
): string | undefined {
  if (!config.frontDoorAuth || !capabilities.has(FRONT_DOOR_AUTH_CAPABILITY)) {
    return undefined
  }
  return config.frontDoorUrl !== null && cellUrl === config.frontDoorUrl ? cellUrl : undefined
}

// AssignmentResponse.alternateCellUrls, as the legacy director's edgeAlternateCellUrls
// (cloud/apps/relay/src/edge-relay-route.ts): the other origin reaching the same object, so a
// desktop can fail over without a director ask. Answered with the front door: the edge's own URL;
// answered with the edge: the front door this ask maps to, if any. Only for an ask carrying
// origin-alternates-v1, only with a front door, and per DIRECTOR_ALTERNATES ('listed': only a host
// DIRECTOR_FRONT_DOOR_HOSTS lists). Anyone else gets no key (shipped desktops parse it strictly).
// Derived on every ask: no epoch or row write.
export function directorAlternateCellUrls(
  config: DirectorConfig,
  capabilities: ReadonlySet<string>,
  relayHostId: string,
  country: string | undefined,
  cellUrl: string
): string[] | undefined {
  if (
    config.alternates === 'off' ||
    config.frontDoorUrl === null ||
    !capabilities.has(ORIGIN_ALTERNATES_CAPABILITY)
  ) {
    return undefined
  }
  if (config.alternates === 'listed' && !config.frontDoorHosts.has(relayHostId)) {
    return undefined
  }
  const alternate =
    cellUrl === config.frontDoorUrl
      ? config.edgeUrl
      : cellUrl === config.edgeUrl
        ? directorFrontDoorFor(config, relayHostId, country)?.url
        : undefined
  return alternate === undefined || alternate === cellUrl ? undefined : [alternate]
}

// GET /v1/regions: a static catalog for the director host dialled (DIRECTOR_HOSTNAME or an alias).
// Shipped desktops require every probe origin to be a subdomain of the director host they dialled;
// each probe host must reach this Worker (its /health) to measure anything.
// Its /health makes a round trip to an object in its region (region-probe.ts), so the probes differ
// by real distance. An unreachable probe only makes the desktop's region choice inconclusive (no
// preferredRegion).
export const DIRECTOR_PROBE_PREFIXES = {
  'us-central1': 'us.probe',
  'asia-east2': 'asia.probe'
} as const satisfies Record<RelayRegion, string>

export function directorRegionCatalog(hostname: string): {
  v: 1
  regions: { region: RelayRegion; probeOrigins: string[] }[]
} {
  return {
    v: 1,
    regions: RELAY_REGIONS.map((region) => ({
      region,
      probeOrigins: [`https://${DIRECTOR_PROBE_PREFIXES[region]}.${hostname}`]
    }))
  }
}

// A desktop's preferred region becomes the object's location hint, used only when the host's
// object is first created (objects never move).
export const REGION_LOCATION_HINT = {
  'us-central1': 'enam',
  'asia-east2': 'apac'
} as const satisfies Record<RelayRegion, DurableObjectLocationHint>

// The object's location hint for an assign routed by `frontDoor` (directorFrontDoorFor). A host
// handed the front door by its country reaches the edge through its load balancer in asia-east2, so
// its object belongs in apac whatever the desktop measured: its probes dial Cloudflare directly,
// not through the front door. A host listed only by id keeps its measured region, as the legacy
// director places it (placeApac = viaFrontDoor && byCountry): it can be anywhere.
export function directorLocationHint(
  frontDoor: { byCountry: boolean } | undefined,
  preferredRegion: RelayRegion | undefined
): DurableObjectLocationHint | undefined {
  if (frontDoor?.byCountry === true) {
    return REGION_LOCATION_HINT['asia-east2']
  }
  return preferredRegion ? REGION_LOCATION_HINT[preferredRegion] : undefined
}
