import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  createOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { BOT_MOVE_METHOD_NAMES } from '../../../../shared/rpc-contract/bots-move-params'
import { OrcaRuntimeService } from '../../orca-runtime'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../core'
import { BOT_MOVE_METHODS } from './bots-move'

function createStubRuntime(): OrcaRuntimeService {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => {})
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(runtime.botMigration.botMigrationJournal, 'listViews').mockResolvedValue([])
  vi.spyOn(runtime, 'getRuntimeId').mockReturnValue('local')
  vi.spyOn(runtime, 'readStoreInstallationId').mockResolvedValue('inst-owner')
  vi.spyOn(runtime.botMigration, 'migrationProfileAccountUserId').mockResolvedValue('acct-1')
  return runtime
}

function stubContext(runtime: OrcaRuntimeService, overrides: Partial<RpcContext>): RpcContext {
  return {
    runtime,
    ...overrides
  }
}

describe('BOT_MOVE_METHODS authorization', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('registers every method in BOT_MOVE_METHOD_NAMES', () => {
    expect(BOT_MOVE_METHODS.map((m) => m.name).sort()).toEqual([...BOT_MOVE_METHOD_NAMES].sort())
  })

  it('rejects unidentified, CLI, agent CLI, mobile, bot-share, plugin, and orchestration callers across all move RPCs', async () => {
    const runtime = createStubRuntime()
    const orcaSessionId = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
    const unauthorizedCallers: { label: string; context: Partial<RpcContext> }[] = [
      { label: 'missing caller', context: { caller: undefined } },
      { label: 'local CLI', context: { caller: { kind: 'local-cli' } } },
      {
        label: 'paired CLI agent',
        context: { caller: { kind: 'paired-device', deviceId: 'dev-1', agent: true } }
      },
      {
        label: 'mobile client',
        context: { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
      },
      {
        label: 'mobile scope',
        context: {
          caller: { kind: 'paired-device', deviceId: 'phone-2' },
          callerScope: { kind: 'mobile' }
        }
      },
      {
        label: 'bot-share teammate',
        context: {
          caller: { kind: 'paired-device', deviceId: 'mate-1' },
          callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-mate' }
        }
      },
      {
        label: 'plugin caller',
        context: {
          caller: { kind: 'desktop' },
          plugin: { key: 'sample-plugin', name: 'Sample Plugin' }
        }
      },
      {
        label: 'orchestration session caller',
        context: {
          caller: { kind: 'desktop' },
          orchestrationCaller: {
            address: formatOrcaSessionAddress(orcaSessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId,
            sessionId: orcaSessionId,
            workspaceId: 'ws-1'
          }
        }
      }
    ]

    for (const method of eraseRpcMethods(BOT_MOVE_METHODS)) {
      if (isStreamingMethod(method)) {
        throw new Error(`Expected unary method for ${method.name}`)
      }
      for (const { label, context } of unauthorizedCallers) {
        await expect(
          method.handler({}, stubContext(runtime, context)),
          `${method.name} should refuse ${label}`
        ).rejects.toThrow('Only the computer owner can move bots between computers.')
      }
    }
  })

  it('allows owner desktop and non-agent paired desktop callers through the auth gate', async () => {
    const runtime = createStubRuntime()
    const stateMethod = BOT_MOVE_METHODS.find((m) => m.name === 'bots.move.state')
    if (!stateMethod || stateMethod.name !== 'bots.move.state') {
      throw new Error('Expected bots.move.state method')
    }
    const callers: NonNullable<RpcContext['caller']>[] = [
      { kind: 'desktop' },
      { kind: 'paired-device', deviceId: 'mac-mini' }
    ]

    for (const caller of callers) {
      const res = await stateMethod.handler(
        {},
        {
          runtime,
          caller,
          clientKind: caller.kind === 'paired-device' ? 'runtime' : undefined
        }
      )
      expect(res.entries).toEqual([])
      expect(res.host.accountUserId).toBe('acct-1')
    }
  })
})
