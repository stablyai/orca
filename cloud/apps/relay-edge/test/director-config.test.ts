// Edge-native director configuration and its pure rules: off unless DIRECTOR_HOSTNAME is set and
// valid, and country routing to the front door.
import { describe, expect, it } from 'vitest'
import { directorCellUrl, parseDirectorConfig } from '../src/director-config'
import { ALIAS_HOST, DIRECTOR_HOST, EDGE_URL, FRONT_DOOR_URL } from './director-fixture'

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
    expect(directorCellUrl(config, 'CN')).toBe(FRONT_DOOR_URL)
    expect(directorCellUrl(config, 'hk')).toBe(FRONT_DOOR_URL)
    expect(directorCellUrl(config, 'US')).toBe(EDGE_URL)
    expect(directorCellUrl(config, 'TW')).toBe(EDGE_URL)
    expect(directorCellUrl(config, undefined)).toBe(EDGE_URL)
  })

  it('without a front door, everyone gets the edge', () => {
    const edgeOnly = parseDirectorConfig({ DIRECTOR_HOSTNAME: DIRECTOR_HOST, DIRECTOR_EDGE_URL: EDGE_URL }).config!
    expect(directorCellUrl(edgeOnly, 'CN')).toBe(EDGE_URL)
  })
})
