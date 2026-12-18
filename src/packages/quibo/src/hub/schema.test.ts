import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HubConfigError, parseHubConfig } from './schema'

const root = resolve('/hubs/demo')

describe('parseHubConfig', () => {
  it('merges machine-local overrides over the team file and resolves paths', () => {
    const config = parseHubConfig(
      root,
      {
        engine: '../engine',
        repos: { api: { base: 'main' }, web: { base: 'main' } },
        mcp: { transport: 'stdio', command: 'run.sh', args: ['a', 'b'] },
        host: { adapter: 'herdr', session: 'team' },
        postgres: { dsn: { envFile: '.env', key: 'DB' } }
      },
      { repos: { api: { path: 'api' }, web: null }, mcp: { args: ['c'] }, host: { session: 'me' } }
    )

    expect(config.engine).toBe(resolve('/hubs/engine'))
    expect(config.repos).toEqual({ api: { base: 'main', path: resolve('/hubs/demo/api') } })
    expect(config.mcp).toEqual({ transport: 'stdio', command: 'run.sh', args: ['c'], env: {} })
    expect(config.host).toEqual({ adapter: 'herdr', session: 'me' })
    expect(config.postgres?.dsn).toEqual({ envFile: resolve('/hubs/demo/.env'), key: 'DB' })
  })

  it('rejects a literal DSN without echoing it', () => {
    const parse = () =>
      parseHubConfig(root, { postgres: { dsn: 'postgres://u:hunter2@db/factory' } })

    expect(parse).toThrow(HubConfigError)
    expect(parse).not.toThrow(/hunter2/)
  })

  it('does not let a __proto__ key reach the prototype', () => {
    const config = parseHubConfig(root, {}, JSON.parse('{"__proto__": {"engine": "/evil"}}'))

    expect(config.engine).toBeUndefined()
  })
})
