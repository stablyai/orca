import { describe, expect, it } from 'vitest'
import { ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV } from '../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { orcadServeProcessSpec } from '../runtime/serve/startup/serve-orcad-launch'
import { BOT_CREATE_HANDLERS } from './bot-create'

function makeContext(entries: Record<string, string | boolean>, isRemote = false) {
  return {
    flags: new Map<string, string | boolean>(Object.entries(entries)),
    json: true,
    client: {
      isRemote,
      call: async () => {
        throw new Error('unexpected RPC call')
      }
    }
  } as never
}

describe('orca bot create validation', () => {
  it('refuses paired/remote targets before issuing any RPC', async () => {
    await expect(
      BOT_CREATE_HANDLERS['bot create'](
        makeContext({ name: 'Triage', purpose: 'Triage bugs.' }, true)
      )
    ).rejects.toThrow(/local Orca/)
  })

  it('rejects unknown --agent values and offer-only flags without --offer', async () => {
    await expect(
      BOT_CREATE_HANDLERS['bot create'](
        makeContext({ name: 'Triage', purpose: 'Triage bugs.', agent: 'not-an-agent' })
      )
    ).rejects.toThrow(/--agent is one of:/)

    const extras: Record<string, string>[] = [
      { on: 'prod' },
      { model: 'gpt-5' },
      { effort: 'high' }
    ]
    for (const extra of extras) {
      await expect(
        BOT_CREATE_HANDLERS['bot create'](
          makeContext({ name: 'Triage', purpose: 'Triage bugs.', ...extra })
        )
      ).rejects.toThrow(/only with --offer/)
    }
  })

  it('resolves the host default agent when --agent is omitted on direct create', async () => {
    const calls: { method: string; params: unknown }[] = []
    await BOT_CREATE_HANDLERS['bot create']({
      flags: new Map<string, string | boolean>(
        Object.entries({ name: 'Triage', purpose: 'Triage bugs.' })
      ),
      json: true,
      client: {
        isRemote: false,
        call: async (method: string, params?: unknown) => {
          calls.push({ method, params })
          if (method === 'bots.agentChoices') {
            return { result: { defaultAgent: 'codex' } }
          }
          return { result: { bot: { id: 'b1', name: 'Triage', folder: 'triage' } } }
        }
      }
    } as never)

    expect(calls.map((c) => c.method)).toEqual(['bots.agentChoices', 'bots.create'])
    expect(calls[1]?.params).toMatchObject({ name: 'Triage', agent: 'codex' })
  })

  it('passes local --worktree selections to bots.create without querying paired servers', async () => {
    const calls: { method: string; params: unknown }[] = []
    await BOT_CREATE_HANDLERS['bot create']({
      flags: new Map<string, string | boolean>(
        Object.entries({
          name: 'Triage',
          purpose: 'Triage bugs.',
          agent: 'codex',
          worktree: 'app'
        })
      ),
      json: true,
      client: {
        isRemote: false,
        call: async (method: string, params?: unknown) => {
          calls.push({ method, params })
          if (method === 'worktree.ps') {
            return {
              result: {
                worktrees: [{ worktreeId: 'wt-local', displayName: 'app', hostId: 'local' }],
                hostScope: { omittedHostIds: ['runtime:prod'] }
              }
            }
          }
          return { result: { bot: { id: 'b1', name: 'Triage', folder: 'triage' } } }
        }
      }
    } as never)

    expect(calls.map((c) => c.method)).toEqual(['worktree.ps', 'bots.create'])
    expect(calls[1]?.params).toMatchObject({
      name: 'Triage',
      agent: 'codex',
      handOff: [{ id: 'wt-local', name: 'app' }]
    })
  })

  it('rejects paired-server --worktree selections in direct create mode', async () => {
    await expect(
      BOT_CREATE_HANDLERS['bot create']({
        flags: new Map<string, string | boolean>(
          Object.entries({
            name: 'Triage',
            purpose: 'Triage bugs.',
            agent: 'codex',
            worktree: 'prod-app'
          })
        ),
        json: true,
        client: {
          isRemote: false,
          call: async (method: string) => {
            if (method === 'worktree.ps') {
              return {
                result: {
                  worktrees: [
                    { worktreeId: 'wt-prod', displayName: 'prod-app', hostId: 'runtime:prod' }
                  ]
                }
              }
            }
            throw new Error(`unexpected RPC call: ${method}`)
          }
        }
      } as never)
    ).rejects.toThrow(/paired server/)

    await expect(
      BOT_CREATE_HANDLERS['bot create']({
        flags: new Map<string, string | boolean>(
          Object.entries({
            name: 'Triage',
            purpose: 'Triage bugs.',
            agent: 'codex',
            worktree: 'prod-fallback'
          })
        ),
        json: true,
        client: {
          isRemote: false,
          call: async (method: string) => {
            if (method === 'worktree.ps') {
              return { result: { worktrees: [] } }
            }
            if (method === 'worktree.show') {
              return {
                result: {
                  worktree: {
                    id: 'wt-prod-2',
                    displayName: 'prod-fallback',
                    hostId: 'runtime:prod'
                  }
                }
              }
            }
            throw new Error(`unexpected RPC call: ${method}`)
          }
        }
      } as never)
    ).rejects.toThrow(/paired server/)
  })

  it('passes allowCliBotCreate to orcad via env instead of argv for mixed-version safety', () => {
    const enabledSpec = orcadServeProcessSpec(
      { kind: 'orcad', runtime: '/slots/1.0.0/orcad', entry: '', version: '1.0.0' },
      { allowCliBotCreate: true },
      '/profile',
      {}
    )
    expect(enabledSpec.args).not.toContain('--allow-cli-bot-create')
    expect(enabledSpec.env?.[ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]).toBe('1')

    const disabledSpec = orcadServeProcessSpec(
      { kind: 'orcad', runtime: '/slots/1.0.0/orcad', entry: '', version: '1.0.0' },
      {},
      '/profile',
      { [ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]: '1' }
    )
    expect(disabledSpec.env?.[ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]).toBe('')
  })
})
