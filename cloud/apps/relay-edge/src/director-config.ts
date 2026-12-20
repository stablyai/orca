// Edge-native director (dark; docs/relay-edge/research/director-removal.md §3, step 1): the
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
//   DIRECTOR_FRONT_DOOR_COUNTRIES  optional, comma-separated ISO codes (default 'CN')
//   DIRECTOR_FRONT_DOOR_AUTH       optional, 'on' or 'off' (default): with 'on', an assign answered
//                                  with the front door carries authOrigin = the front door, for an
//                                  ask carrying front-door-auth-v1 (as the legacy director's
//                                  director/edge.json frontDoorAuth). Set it only where the front
//                                  door also serves the token endpoints. Any other value is
//                                  reported and treated as 'off'; the endpoints stay on.
//   DIRECTOR_TAKE_BACK             optional, '1' only once the legacy director places no host: a
//                                  host whose row still names another cell is then taken back
//                                  (director-assign.ts), and the legacy director's assign, export
//                                  and drain calls are refused (host-relay.ts), so a legacy writer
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
  takeBack: boolean
}

// What the client dialled: a trusted ingress hop's origin, else the Worker's own URL.
export function dialledHostname(request: Request, ingress: { origin: string } | null): string {
  return new URL(ingress?.origin ?? request.url).hostname.toLowerCase()
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const COUNTRY = /^[A-Z]{2}$/
const configs = new WeakMap<object, DirectorConfig | null>()
// Mirrors relay-contract RELAY_HOST_CAPABILITIES_HEADER / RELAY_HOST_CAPABILITY_FRONT_DOOR_AUTH.
export const HOST_CAPABILITIES_HEADER = 'x-orca-host-capabilities'
const FRONT_DOOR_AUTH_CAPABILITY = 'front-door-auth-v1'

// As the legacy director's parseRelayHostCapabilities: trimmed tokens of 1..64 chars, the first 16.
export function parseHostCapabilities(header: string | null): ReadonlySet<string> {
  return new Set((header ?? '').split(',').map((token) => token.trim()).filter((token) => token.length > 0 && token.length <= 64).slice(0, 16))
}

function canonicalHttpsOrigin(value: string | undefined): string | null {
  if (!value || !URL.canParse(value)) { return null }
  const url = new URL(value)
  return url.protocol === 'https:' && url.origin === value ? value : null
}

export function parseDirectorConfig(env: Pick<Env, 'DIRECTOR_HOSTNAME' | 'DIRECTOR_HOSTNAME_ALIASES' | 'DIRECTOR_EDGE_URL' | 'DIRECTOR_FRONT_DOOR_URL' | 'DIRECTOR_FRONT_DOOR_COUNTRIES' | 'DIRECTOR_FRONT_DOOR_AUTH' | 'DIRECTOR_TAKE_BACK'>): { config: DirectorConfig | null; problems: string[] } {
  const hostname = env.DIRECTOR_HOSTNAME?.trim().toLowerCase() ?? ''
  if (!hostname) { return { config: null, problems: [] } }
  const edgeUrl = canonicalHttpsOrigin(env.DIRECTOR_EDGE_URL?.trim())
  const frontDoorRaw = env.DIRECTOR_FRONT_DOOR_URL?.trim()
  const frontDoorUrl = frontDoorRaw ? canonicalHttpsOrigin(frontDoorRaw) : null
  const countries = (env.DIRECTOR_FRONT_DOOR_COUNTRIES ?? 'CN').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean)
  const frontDoorAuthRaw = env.DIRECTOR_FRONT_DOOR_AUTH?.trim() ?? ''
  const takeBackRaw = env.DIRECTOR_TAKE_BACK?.trim() ?? ''
  const problems = [
    HOSTNAME.test(hostname) ? '' : 'hostname_invalid',
    edgeUrl ? '' : 'edge_url_invalid',
    frontDoorRaw && !frontDoorUrl ? 'front_door_url_invalid' : '',
    countries.every((c) => COUNTRY.test(c)) ? '' : 'countries_invalid',
    ['', '0', '1'].includes(takeBackRaw) ? '' : 'take_back_invalid',
    // Handing out the director's own hostname as a cell would loop the client back here.
    [edgeUrl, frontDoorUrl].some((u) => u !== null && new URL(u).hostname === hostname) ? 'cell_url_is_director' : '',
    // The front door is told apart from the edge by its URL (directorLocationHint).
    frontDoorUrl !== null && frontDoorUrl === edgeUrl ? 'front_door_is_edge' : ''
  ].filter(Boolean)
  // A bad DIRECTOR_FRONT_DOOR_AUTH only turns authOrigin off: the endpoints (/v1/regions is live) keep answering.
  // A bad alias is only left out: DIRECTOR_HOSTNAME and the other aliases keep answering. An alias
  // that is a cell's hostname would take that cell's requests (and loop its clients back here).
  const cellHosts = [edgeUrl, frontDoorUrl].flatMap((u) => (u === null ? [] : [new URL(u).hostname]))
  const aliasesRaw = (env.DIRECTOR_HOSTNAME_ALIASES ?? '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean)
  const aliasOk = (alias: string) => HOSTNAME.test(alias) && !cellHosts.includes(alias)
  const aliases = [...new Set(aliasesRaw.filter((alias) => aliasOk(alias) && alias !== hostname))]
  const soft = [
    ['', 'off', 'on'].includes(frontDoorAuthRaw) ? '' : 'front_door_auth_invalid',
    aliasesRaw.every(aliasOk) ? '' : 'hostname_aliases_invalid'
  ].filter(Boolean)
  if (problems.length > 0 || !edgeUrl) { return { config: null, problems: [...problems, ...soft] } }
  return {
    config: { hostname, aliases, edgeUrl, frontDoorUrl, frontDoorCountries: countries, frontDoorAuth: frontDoorAuthRaw === 'on', takeBack: takeBackRaw === '1' },
    problems: soft
  }
}

// Validated once per isolate, like edgeConfig.
export function directorConfig(env: Env): DirectorConfig | null {
  if (!env.DIRECTOR_HOSTNAME) { return null }
  const cached = configs.get(env)
  if (cached !== undefined) { return cached }
  const { config, problems } = parseDirectorConfig(env)
  configs.set(env, config)
  if (problems.length > 0) {
    console.error(JSON.stringify({ event: 'relay_edge_director_config_invalid', problems }))
    for (const problem of problems) { metric(env, 'director', 1, `config:${problem}`) }
  }
  return config
}

// Country routing (§3): the front door for its countries, else the edge. The country is the
// trusted ingress hop's client country, else the platform's (request.cf) for a direct request.
export function directorCellUrl(config: DirectorConfig, country: string | undefined): string {
  if (config.frontDoorUrl && country && config.frontDoorCountries.includes(country.toUpperCase())) { return config.frontDoorUrl }
  return config.edgeUrl
}

// AssignmentResponse.authOrigin, as the legacy director's edgeAuthOrigin (cloud/apps/relay/src/
// edge-relay-route.ts): only for an ask carrying front-door-auth-v1, only with
// DIRECTOR_FRONT_DOOR_AUTH on, and only for an answer whose cellUrl is the front door; its value is
// that cellUrl. Anyone else gets no key (shipped desktops parse the answer strictly).
export function directorAuthOrigin(config: DirectorConfig, capabilities: ReadonlySet<string>, cellUrl: string): string | undefined {
  if (!config.frontDoorAuth || !capabilities.has(FRONT_DOOR_AUTH_CAPABILITY)) { return undefined }
  return config.frontDoorUrl !== null && cellUrl === config.frontDoorUrl ? cellUrl : undefined
}

// GET /v1/regions: a static catalog for the director host dialled (DIRECTOR_HOSTNAME or an alias).
// Shipped desktops require every probe origin to be a subdomain of the director host they dialled;
// each probe host must reach this Worker (its /health) to measure anything.
// Its /health makes a round trip to an object in its region (region-probe.ts), so the probes differ
// by real distance. An unreachable probe only makes the desktop's region choice inconclusive (no
// preferredRegion).
export const DIRECTOR_PROBE_PREFIXES = { 'us-central1': 'us.probe', 'asia-east2': 'asia.probe' } as const satisfies Record<RelayRegion, string>

export function directorRegionCatalog(hostname: string): { v: 1; regions: { region: RelayRegion; probeOrigins: string[] }[] } {
  return { v: 1, regions: RELAY_REGIONS.map((region) => ({ region, probeOrigins: [`https://${DIRECTOR_PROBE_PREFIXES[region]}.${hostname}`] })) }
}

// A desktop's preferred region becomes the object's location hint, used only when the host's
// object is first created (objects never move).
export const REGION_LOCATION_HINT = { 'us-central1': 'enam', 'asia-east2': 'apac' } as const satisfies Record<RelayRegion, DurableObjectLocationHint>

// The object's location hint for an assign answered with `cellUrl`. A host handed the front door
// reaches the edge through its load balancer in asia-east2, so its object belongs in apac whatever
// the desktop measured: its probes dial Cloudflare directly, not through the front door.
export function directorLocationHint(config: DirectorConfig, cellUrl: string, preferredRegion: RelayRegion | undefined): DurableObjectLocationHint | undefined {
  if (config.frontDoorUrl !== null && cellUrl === config.frontDoorUrl) { return REGION_LOCATION_HINT['asia-east2'] }
  return preferredRegion ? REGION_LOCATION_HINT[preferredRegion] : undefined
}
