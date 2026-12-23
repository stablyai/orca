import { describe, expect, it } from 'vitest'
import { ignoresRemoteSelection } from '../dispatch/remote-selection-scope'
import { AGENT_HOOK_HANDLERS } from './agent-hooks'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'

describe('CLI agent hooks status routing and fallback (#27399)', () => {
  it('routes agent hooks status remotely only on explicit --environment or --pairing-code', () => {
    expect(ignoresRemoteSelection(['agent', 'hooks', 'status'])).toBe(true)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'status'], new Map([['environment', 'ssh-1']]))
    ).toBe(false)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'status'], new Map([['pairing-code', 'code-1']]))
    ).toBe(false)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'on'], new Map([['environment', 'ssh-1']]))
    ).toBe(true)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'off'], new Map([['environment', 'ssh-1']]))
    ).toBe(true)
  })

  it('prints remote target and reports incompatible_runtime when an older remote server lacks agentHooks.status', async () => {
    const logged: string[] = []
    const origLog = console.log
    console.log = (msg?: unknown) => logged.push(String(msg ?? ''))
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remote branch only reads isRemote, environmentSelector, and call.
      const okClient = {
        isRemote: true,
        environmentSelector: 'prod-ssh',
        call: async () => ({
          id: '1',
          ok: true as const,
          result: {
            enabled: true,
            statuses: [
              {
                agent: 'claude',
                state: 'installed',
                configPath: '/home/dev/.claude/settings.json',
                managedHooksPresent: true,
                detail: null
              }
            ]
          },
          _meta: { runtimeId: 'remote-1' }
        })
      } as unknown as RuntimeClient

      await AGENT_HOOK_HANDLERS['agent hooks status']!({
        client: okClient,
        cwd: process.cwd(),
        json: true,
        flags: new Map([['environment', 'prod-ssh']])
      })
    } finally {
      console.log = origLog
    }
    const parsed = JSON.parse(logged.join('\n'))
    expect(parsed.result).toMatchObject({ target: 'prod-ssh', enabled: true, appliedBy: 'runtime' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remote branch only reads isRemote and call.
    const oldClient = {
      isRemote: true,
      environmentSelector: 'old-ssh',
      call: async () => {
        throw new RuntimeClientError('method_not_found', 'Method not found')
      }
    } as unknown as RuntimeClient

    await expect(
      AGENT_HOOK_HANDLERS['agent hooks status']!({
        client: oldClient,
        cwd: process.cwd(),
        json: true,
        flags: new Map([['environment', 'old-ssh']])
      })
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof RuntimeClientError && err.code === 'incompatible_runtime'
    )
  })
})
