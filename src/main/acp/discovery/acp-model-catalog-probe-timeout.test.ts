import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { createAcpModelCatalogProbe } from './acp-model-catalog-probe'

const tempRoots: string[] = []

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-acp-probe-timeout-'))
  tempRoots.push(dir)
  return dir
}

it('bounds a command model listing with the shared probe timeout', async () => {
  const dataDirectory = await makeTempDir()
  const spec: AcpLaunchSpec = {
    ...COPILOT_LAUNCH_SPEC,
    modelDiscovery: {
      kind: 'command',
      args: [],
      parse: () => [{ id: 'model-a', label: 'Model A', isDefault: true, efforts: [] }],
      listingNamesConfiguredModel: false
    }
  }
  let observedTimeout: number | null | undefined
  const probe = createAcpModelCatalogProbe(spec, {
    dataDirectory,
    homePath: dataDirectory,
    resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveCommand: () => '/usr/bin/copilot',
    probeVersion: async () => ({ version: '1.0.119' }),
    runListing: async (_launch, options) => {
      observedTimeout = options.timeoutMs
      return 'Model A'
    }
  })

  const result = await probe(
    { variable: 'COPILOT_HOME', path: dataDirectory },
    { workspacePath: '/work/user-repo' }
  )

  expect(result.models.map((model) => model.id)).toEqual(['model-a'])
  expect(observedTimeout).toBe(AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS)
})

it('bounds a session model listing with the shared probe timeout', async () => {
  const dataDirectory = await makeTempDir()
  const spec: AcpLaunchSpec = {
    ...COPILOT_LAUNCH_SPEC,
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      inPrivateFolder: true,
      discardSession: async () => {}
    }
  }
  const probe = createAcpModelCatalogProbe(spec, {
    dataDirectory,
    homePath: dataDirectory,
    resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveCommand: () => '/usr/bin/copilot',
    probeVersion: async () => ({ version: '1.0.119' }),
    probeTimeoutMs: 50,
    connectSession: () => ({
      initialize: () => new Promise<never>(() => {}),
      start: () => new Promise<never>(() => {}),
      setConfigOption: () => new Promise<never>(() => {}),
      deleteSession: async () => ({}),
      close: async () => false,
      onExit: () => {}
    })
  })

  const outcome = await probe(
    { variable: 'COPILOT_HOME', path: dataDirectory },
    { workspacePath: '/work/user-repo' }
  ).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  )
  expect(outcome).toContain('timed out')
})
