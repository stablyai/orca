import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  createAcpModelCatalogProbe,
  type AcpModelCatalogProbeDeps
} from './acp-model-catalog-probe'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { AgentModelCatalogProbeError } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { harness } from '../../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'
import { AGENT_MODEL_CATALOG_FAILURE_TTL_MS } from '../../native-chat/agent-model-catalog/agent-model-catalog-failures'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { OpenCodeAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const accountHome: OpenCodeAgentSessionAccountHome = {
  kind: 'opencode',
  locator: { kind: 'unmanaged' }
}

it('a configured listing command that exits says so without refusing chats, until a listing succeeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-opencode-listing-exit-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'), '', {
    mode: 0o755
  })
  const registered = acpLaunchSpecFor('opencode')!
  // Unit tests have no managed-account service; the unmanaged account passes the environment through.
  const spec: AcpLaunchSpec = {
    ...registered,
    account: { ...registered.account, environment: (_home, env) => ({ ...env }) }
  }
  const runListing = vi
    .fn<NonNullable<AcpModelCatalogProbeDeps['runListing']>>()
    .mockRejectedValueOnce(
      new AgentModelCatalogProbeError('opencode exited 1', 'exit', false, {
        exitCode: 1,
        stdout: '',
        stderr: 'unknown option --dangerously-skip-permissions'
      })
    )
    .mockResolvedValue('openai/gpt-5\n{"name":"GPT-5"}\n')
  const probe = createAcpModelCatalogProbe(spec, {
    dataDirectory: join(root, 'data'),
    homePath: join(root, 'home'),
    resolveEnvironment: async () => ({ PATH: root }),
    resolveCommandSettings: () => ({
      agentCmdOverrides: { opencode: 'opencode --dangerously-skip-permissions' }
    }),
    probeVersion: async () => ({ version: '1.20.0' }),
    runListing
  })
  let now = 1000
  const { service } = harness('codex', {
    probes: { opencode: probe },
    resolveAccountHome: async () => accountHome,
    store: new AgentModelCatalogStore({ now: () => now })
  })
  const read = () => service.read({ agent: 'opencode', waitForListing: true })

  const failed = await read()
  expect(runListing.mock.calls[0]?.[0].args).toEqual([
    '--dangerously-skip-permissions',
    'models',
    '--verbose'
  ])
  expect(failed).toEqual({
    origin: 'unknown',
    listingFailure: { reason: 'commandExited', exitCode: 1, configured: true }
  })

  // The hold answers from the failure without listing again.
  expect((await read()).listingFailure).toEqual(failed.listingFailure)
  expect(runListing).toHaveBeenCalledTimes(1)

  now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  const listed = await read()
  expect(runListing).toHaveBeenCalledTimes(2)
  expect(listed.origin).toBe('probe')
  expect(listed.listingFailure).toBeUndefined()
  expect(listed.unavailable).toBeUndefined()
})
