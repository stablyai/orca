import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { createAcpModelCatalogProbe } from './acp-model-catalog-probe'

const omp = acpLaunchSpecFor('omp')
if (!omp) {
  throw new Error('omp has no ACP launch spec')
}

it('runs the OMP listing with project env defaults and stamps changes to them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-omp-catalog-project-env-'))
  try {
    const executable = join(root, process.platform === 'win32' ? 'omp.cmd' : 'omp')
    await writeFile(executable, '', { mode: 0o755 })
    const launches: ProviderProcessLaunch[] = []
    const exitHandlers = new Set<() => void>()
    let exited = false
    const emitExit = () => {
      if (!exited) {
        exited = true
        exitHandlers.forEach((handler) => handler())
      }
    }
    const probe = createAcpModelCatalogProbe(omp, {
      dataDirectory: root,
      homePath: root,
      resolveEnvironment: async () => ({ PATH: root }),
      resolveCommand: () => executable,
      probeVersion: async () => ({ version: '18.12.6' }),
      connectSession: (launch) => {
        launches.push(launch)
        return {
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { delete: {} } }
          }),
          start: async () => ({
            kind: 'new' as const,
            sessionId: 'listing-session-1',
            response: {
              sessionId: 'listing-session-1',
              models: {
                currentModelId: 'google-vertex/gemini-3-pro',
                availableModels: [{ modelId: 'google-vertex/gemini-3-pro', name: 'Gemini 3 Pro' }]
              },
              configOptions: []
            }
          }),
          setConfigOption: async () => ({ configOptions: [] }),
          deleteSession: async () => ({}),
          close: async () => {
            emitExit()
            return true
          },
          onExit: (handler: () => void) => {
            if (exited) {
              handler()
            } else {
              exitHandlers.add(handler)
            }
          }
        }
      }
    })
    const home = { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'agent') }
    const projectEnv = {
      GOOGLE_CLOUD_PROJECT: 'vertex-project',
      GOOGLE_CLOUD_LOCATION: 'us-central1'
    }
    const stampWithoutProject = (await probe.resolve?.(home, root, 'snapshot'))?.inputStamp
    const resolved = await probe.resolve?.(home, root, 'snapshot', undefined, undefined, {
      projectEnv
    })
    expect(resolved?.inputStamp).not.toBe(stampWithoutProject)
    await resolved?.run()
    expect(launches[0]?.env).toMatchObject(projectEnv)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
