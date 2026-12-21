// Edge-native director configuration and its pure rules: off unless DIRECTOR_HOSTNAME is set and
// valid, and country routing to the front door.
import { describe, expect, it } from 'vitest'
import { directorAlternateCellUrls, directorAuthOrigin, directorCellUrl, directorFallbackCellUrl, directorFrontDoorFor, directorLocationHint, parseDirectorConfig, type DirectorConfig } from '../src/director-config'
import { ALIAS_HOST, DIRECTOR_HOST, EDGE_URL, FRONT_DOOR_URL } from './director-fixture'

// Obviously fake 16-character host ids.
const LISTED = 'AAAAAAAAAAAAAAAA'
const LISTED_2 = 'BBBBBBBBBBBBBBBB'
const UNLISTED = 'CCCCCCCCCCCCCCCC'
const VALID = { DIRECTOR_HOSTNAME: DIRECTOR_HOST, DIRECTOR_EDGE_URL: EDGE_URL, DIRECTOR_FRONT_DOOR_URL: FRONT_DOOR_URL }

describe('director config', () => {
  it('parses a valid setup; the front door is optional and defaults to CN', () => {
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_HOSTNAME: 'Director-Next.Relay.Example' }).config).toEqual({
      hostname: DIRECTOR_HOST,
      aliases: [],
      edgeUrl: EDGE_URL,
      frontDoorUrl: FRONT_DOOR_URL,
      frontDoorCountries: ['CN'],
      frontDoorAuth: false,
      frontDoorHosts: new Set(),
      alternates: 'off',
      takeBack: false
    })
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_AUTH: 'on' }).config?.frontDoorAuth).toBe(true)
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_AUTH: 'off' }).config?.frontDoorAuth).toBe(false)
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_TAKE_BACK: '1' }).config?.takeBack).toBe(true)
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_TAKE_BACK: '0' }).config?.takeBack).toBe(false)
    expect(parseDirectorConfig({ DIRECTOR_HOSTNAME: DIRECTOR_HOST, DIRECTOR_EDGE_URL: EDGE_URL }).config?.frontDoorUrl).toBeNull()
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_COUNTRIES: 'cn, hk' }).config?.frontDoorCountries).toEqual(['CN', 'HK'])
  })

  it('takes alias hostnames; a bad entry is reported and left out, never turning the director off', () => {
    const aliases = (value: string) => parseDirectorConfig({ ...VALID, DIRECTOR_HOSTNAME_ALIASES: value })
    expect(aliases(` ${ALIAS_HOST.toUpperCase()} , alias-2.relay.example,`)).toEqual({ config: expect.objectContaining({ hostname: DIRECTOR_HOST, aliases: [ALIAS_HOST, 'alias-2.relay.example'] }), problems: [] })
    expect(aliases('').config?.aliases).toEqual([])
    // Repeats, and the primary itself, are dropped quietly.
    expect(aliases(`${ALIAS_HOST},${ALIAS_HOST},${DIRECTOR_HOST}`)).toEqual({ config: expect.objectContaining({ aliases: [ALIAS_HOST] }), problems: [] })
    // Not a hostname, or a cell's hostname (it would take that cell's requests): reported, left out.
    for (const bad of [`https://${ALIAS_HOST}`, 'not a host', '*.relay.example', new URL(EDGE_URL).hostname, new URL(FRONT_DOOR_URL).hostname]) {
      expect(aliases(`${bad},${ALIAS_HOST}`)).toEqual({ config: expect.objectContaining({ hostname: DIRECTOR_HOST, aliases: [ALIAS_HOST] }), problems: ['hostname_aliases_invalid'] })
    }
    // A malformed primary setup stays off, and still names the alias problem.
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_EDGE_URL: '', DIRECTOR_HOSTNAME_ALIASES: 'x y' })).toEqual({ config: null, problems: ['edge_url_invalid', 'hostname_aliases_invalid'] })
  })

  it('stays off and names the problem for a malformed setup', () => {
    const problems = (vars: Record<string, string>) => parseDirectorConfig({ ...VALID, ...vars })
    expect(problems({ DIRECTOR_EDGE_URL: '' })).toEqual({ config: null, problems: ['edge_url_invalid'] })
    expect(problems({ DIRECTOR_EDGE_URL: 'https://edge.relay.example/' }).problems).toEqual(['edge_url_invalid'])
    expect(problems({ DIRECTOR_EDGE_URL: 'http://edge.relay.example' }).problems).toEqual(['edge_url_invalid'])
    expect(problems({ DIRECTOR_FRONT_DOOR_URL: 'cn.relay.example' }).problems).toEqual(['front_door_url_invalid'])
    // A bad front-door-auth value is reported but only turns authOrigin off.
    expect(problems({ DIRECTOR_FRONT_DOOR_AUTH: '1' })).toEqual({ config: expect.objectContaining({ frontDoorAuth: false }), problems: ['front_door_auth_invalid'] })
    expect(problems({ DIRECTOR_FRONT_DOOR_COUNTRIES: 'China' }).problems).toEqual(['countries_invalid'])
    expect(problems({ DIRECTOR_HOSTNAME: 'https://director' }).problems).toEqual(['hostname_invalid'])
    expect(problems({ DIRECTOR_TAKE_BACK: 'true' }).problems).toEqual(['take_back_invalid'])
    // Handing out the director's own host as a cell would send clients in a loop.
    expect(problems({ DIRECTOR_EDGE_URL: `https://${DIRECTOR_HOST}` }).problems).toEqual(['cell_url_is_director'])
    expect(problems({ DIRECTOR_FRONT_DOOR_URL: EDGE_URL }).problems).toEqual(['front_door_is_edge'])
  })
})

describe('country routing', () => {
  const config = parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_COUNTRIES: 'CN,HK' }).config!

  it('sends the front door countries to the front door and everyone else to the edge', () => {
    expect(directorCellUrl(config, UNLISTED, 'CN')).toBe(FRONT_DOOR_URL)
    expect(directorCellUrl(config, UNLISTED, 'hk')).toBe(FRONT_DOOR_URL)
    expect(directorCellUrl(config, UNLISTED, 'US')).toBe(EDGE_URL)
    expect(directorCellUrl(config, UNLISTED, 'TW')).toBe(EDGE_URL)
    expect(directorCellUrl(config, UNLISTED, undefined)).toBe(EDGE_URL)
  })

  it('without a front door, everyone gets the edge', () => {
    const edgeOnly = parseDirectorConfig({ DIRECTOR_HOSTNAME: DIRECTOR_HOST, DIRECTOR_EDGE_URL: EDGE_URL }).config!
    expect(directorCellUrl(edgeOnly, UNLISTED, 'CN')).toBe(EDGE_URL)
  })
})

describe('per-host front door (DIRECTOR_FRONT_DOOR_HOSTS)', () => {
  const hosts = (value: string, vars: Record<string, string> = {}) => parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_HOSTS: value, ...vars })
  const listed: DirectorConfig = hosts(`${LISTED}, ${LISTED_2}`).config!

  it('parses comma or whitespace separated ids', () => {
    expect(hosts(` ${LISTED},${LISTED_2}\n${LISTED} `)).toEqual({ config: expect.objectContaining({ frontDoorHosts: new Set([LISTED, LISTED_2]) }), problems: [] })
    expect(hosts('').config?.frontDoorHosts).toEqual(new Set())
  })

  it('reads the common paste forms: a JSON array of strings, surrounding quotes, semicolons', () => {
    const both = { config: expect.objectContaining({ frontDoorHosts: new Set([LISTED, LISTED_2]) }), problems: [] }
    expect(hosts(JSON.stringify([LISTED, LISTED_2]))).toEqual(both)
    expect(hosts(`[ "${LISTED}", "${LISTED_2}" ]`)).toEqual(both)
    expect(hosts(`"${LISTED},${LISTED_2}"`)).toEqual(both)
    expect(hosts(`'${LISTED}; ${LISTED_2}'`)).toEqual(both)
    expect(hosts(`${LISTED};${LISTED_2};`)).toEqual(both)
  })

  it('a non-string binding is reported and treated as unset, never thrown', () => {
    for (const value of [[LISTED], { [LISTED]: true }, 42, true]) {
      expect(parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_HOSTS: value })).toEqual({
        config: expect.objectContaining({ frontDoorHosts: new Set() }),
        problems: ['director_front_door_hosts_not_text']
      })
      expect(parseDirectorConfig({ ...VALID, DIRECTOR_ALTERNATES: value })).toEqual({
        config: expect.objectContaining({ alternates: 'off' }),
        problems: ['director_alternates_not_text']
      })
    }
    // Any director binding: a non-string required one turns the endpoints off, reported.
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_EDGE_URL: [EDGE_URL] })).toEqual({ config: null, problems: ['director_edge_url_not_text', 'edge_url_invalid'] })
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_HOSTNAME: { host: DIRECTOR_HOST } })).toEqual({ config: null, problems: ['director_hostname_not_text'] })
  })

  it('hosts only: with DIRECTOR_FRONT_DOOR_COUNTRIES empty no country maps, listed hosts still do', () => {
    const only = hosts(LISTED, { DIRECTOR_FRONT_DOOR_COUNTRIES: '' })
    expect(only.problems).toEqual([])
    expect(only.config?.frontDoorCountries).toEqual([])
    expect(directorCellUrl(only.config!, UNLISTED, 'CN')).toBe(EDGE_URL)
    expect(directorFrontDoorFor(only.config!, LISTED, 'CN')).toEqual({ url: FRONT_DOOR_URL, byCountry: false })
    expect(directorLocationHint(directorFrontDoorFor(only.config!, LISTED, 'CN'), 'us-central1')).toBe('enam')
  })

  it('a bad entry is reported and left out; the rest stay listed and the endpoints stay on', () => {
    for (const bad of ['short', `${LISTED}X`, 'AAAAAAAA.AAAAAAA', 'https://edge']) {
      expect(hosts(`${bad},${LISTED}`)).toEqual({ config: expect.objectContaining({ hostname: DIRECTOR_HOST, frontDoorHosts: new Set([LISTED]) }), problems: ['front_door_hosts_invalid'] })
    }
    // Over the cap (the 5 KB secret size bounds it anyway): the first 300 are kept.
    const many = Array.from({ length: 301 }, (_, i) => i.toString(16).padStart(16, '0'))
    const capped = hosts(many.join(','))
    expect(capped.problems).toEqual(['front_door_hosts_too_many'])
    expect(capped.config?.frontDoorHosts.size).toBe(300)
    expect(capped.config?.frontDoorHosts.has(many[300])).toBe(false)
    // Without a front door: reported, and nobody is listed.
    const noDoor = parseDirectorConfig({ DIRECTOR_HOSTNAME: DIRECTOR_HOST, DIRECTOR_EDGE_URL: EDGE_URL, DIRECTOR_FRONT_DOOR_HOSTS: LISTED })
    expect(noDoor).toEqual({ config: expect.objectContaining({ frontDoorHosts: new Set() }), problems: ['front_door_hosts_without_front_door'] })
    expect(directorCellUrl(noDoor.config!, LISTED, 'US')).toBe(EDGE_URL)
  })

  it('a listed host gets the front door whatever its country; only a country match is by country', () => {
    expect(directorFrontDoorFor(listed, LISTED, 'US')).toEqual({ url: FRONT_DOOR_URL, byCountry: false })
    expect(directorFrontDoorFor(listed, LISTED, undefined)).toEqual({ url: FRONT_DOOR_URL, byCountry: false })
    expect(directorFrontDoorFor(listed, LISTED, 'CN')).toEqual({ url: FRONT_DOOR_URL, byCountry: true })
    expect(directorFrontDoorFor(listed, UNLISTED, 'US')).toBeUndefined()
    expect(directorCellUrl(listed, UNLISTED, 'US')).toBe(EDGE_URL)
    expect(directorCellUrl(listed, UNLISTED, 'CN')).toBe(FRONT_DOOR_URL)
  })

  it('places only a by-country host in apac; a listed one keeps its measured region', () => {
    expect(directorLocationHint(directorFrontDoorFor(listed, LISTED, 'US'), 'us-central1')).toBe('enam')
    expect(directorLocationHint(directorFrontDoorFor(listed, LISTED, 'US'), undefined)).toBeUndefined()
    expect(directorLocationHint(directorFrontDoorFor(listed, LISTED, 'CN'), 'us-central1')).toBe('apac')
  })

  it('the resolve and invite fallback is the front door for a listed host, whatever the asker country', () => {
    expect(directorFallbackCellUrl(listed, LISTED)).toBe(FRONT_DOOR_URL)
    expect(directorFallbackCellUrl(listed, UNLISTED)).toBe(EDGE_URL)
  })

  it('authOrigin applies to a listed host answered with the front door', () => {
    const auth = hosts(LISTED, { DIRECTOR_FRONT_DOOR_AUTH: 'on' }).config!
    const capable = new Set(['front-door-auth-v1'])
    expect(directorAuthOrigin(auth, capable, directorCellUrl(auth, LISTED, 'US'))).toBe(FRONT_DOOR_URL)
    expect(directorAuthOrigin(auth, capable, directorCellUrl(auth, UNLISTED, 'US'))).toBeUndefined()
  })
})

describe('origin alternates (DIRECTOR_ALTERNATES)', () => {
  const CAPABLE = new Set(['origin-alternates-v1'])
  const NONE = new Set<string>()
  const withAlternates = (mode: string) => parseDirectorConfig({ ...VALID, DIRECTOR_FRONT_DOOR_HOSTS: LISTED, DIRECTOR_ALTERNATES: mode }).config!
  // The answer an ask gets, and its alternates.
  const alternates = (config: DirectorConfig, host: string, country: string | undefined, capabilities: ReadonlySet<string> = CAPABLE) =>
    directorAlternateCellUrls(config, capabilities, host, country, directorCellUrl(config, host, country))

  it('off (also unset or invalid): nobody', () => {
    for (const mode of ['', 'off', 'on', 'LISTED']) {
      const config = withAlternates(mode)
      expect(config.alternates).toBe('off')
      expect(alternates(config, LISTED, 'US')).toBeUndefined()
      expect(alternates(config, UNLISTED, 'CN')).toBeUndefined()
    }
    expect(parseDirectorConfig({ ...VALID, DIRECTOR_ALTERNATES: 'yes' })).toEqual({ config: expect.objectContaining({ alternates: 'off' }), problems: ['alternates_invalid'] })
  })

  it('listed: only a host listed by id', () => {
    const config = withAlternates('listed')
    expect(alternates(config, LISTED, 'US')).toEqual([EDGE_URL])
    expect(alternates(config, LISTED, 'CN')).toEqual([EDGE_URL])
    expect(alternates(config, UNLISTED, 'CN')).toBeUndefined()
    expect(alternates(config, UNLISTED, 'US')).toBeUndefined()
  })

  it('country: any host the front door maps, by id or by country', () => {
    const config = withAlternates('country')
    expect(alternates(config, LISTED, 'US')).toEqual([EDGE_URL])
    expect(alternates(config, UNLISTED, 'CN')).toEqual([EDGE_URL])
    expect(alternates(config, UNLISTED, 'US')).toBeUndefined()
    // A host answered with the edge that this ask maps to the front door (a URL handed earlier).
    expect(directorAlternateCellUrls(config, CAPABLE, UNLISTED, 'CN', EDGE_URL)).toEqual([FRONT_DOOR_URL])
    expect(directorAlternateCellUrls(config, CAPABLE, UNLISTED, 'US', FRONT_DOOR_URL)).toEqual([EDGE_URL])
  })

  it('never without the capability or without a front door', () => {
    for (const mode of ['listed', 'country']) {
      expect(alternates(withAlternates(mode), LISTED, 'US', NONE)).toBeUndefined()
      expect(alternates(withAlternates(mode), LISTED, 'US', new Set(['front-door-auth-v1']))).toBeUndefined()
    }
    const noDoor = parseDirectorConfig({ DIRECTOR_HOSTNAME: DIRECTOR_HOST, DIRECTOR_EDGE_URL: EDGE_URL, DIRECTOR_ALTERNATES: 'country' }).config!
    expect(alternates(noDoor, UNLISTED, 'CN')).toBeUndefined()
  })
})
