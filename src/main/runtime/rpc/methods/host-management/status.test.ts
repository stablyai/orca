import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import { initializeActiveTeamProfile } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../../../orca-profiles/managed-policy/managed-policy-state'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { STATUS_METHODS } from './status'

const NOW = 1_800_000_000_000

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get reads only these row fields.
const working = {
  paneKey: 'pane-1',
  state: 'working',
  connectionId: null,
  receivedAt: NOW
} as AgentStatusIpcPayload

async function readStatus(params?: unknown): Promise<unknown> {
  const runtime = new OrcaRuntimeService(null, undefined, {
    getAgentStatusSnapshot: () => [working]
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: STATUS_METHODS })
  const response = await dispatcher.dispatch({
    id: '1',
    authToken: 'test',
    method: 'status.get',
    params
  })
  return response.ok ? response.result : response.error
}

// A shared agent's teammate view is bot-share-call-admission.test.ts's.
describe('status.get host capacity', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))
  afterEach(() => {
    vi.useRealTimers()
    resetManagedPolicyStateForTests()
  })

  it('reports the host and its agents on a full status', async () => {
    expect(await readStatus()).toMatchObject({
      hostCapacity: {
        cpuCores: expect.any(Number),
        memoryTotalBytes: expect.any(Number),
        activeAgentCount: 1
      }
    })
  })

  it('withholds the host until a managed device signs in', async () => {
    initializeActiveTeamProfile('/tmp/orca-test', createDefaultLocalOrcaProfile(1))(undefined)
    setManagedPolicyStateForTests({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: 72,
        source: 'macos-mdm'
      }
    })
    const status = await readStatus()
    expect(status).toHaveProperty('capabilities')
    expect(status).not.toHaveProperty('hostCapacity')
  })

  it('keeps a liveness probe to its two fields', async () => {
    expect(Object.keys(Object(await readStatus({ probe: true }))).sort()).toEqual([
      'graphStatus',
      'runtimeId'
    ])
  })
})
