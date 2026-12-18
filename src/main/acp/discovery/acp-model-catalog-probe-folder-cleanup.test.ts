import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpRunFolder } from '../launch/acp-private-temp'
import { createAcpModelCatalogProbe } from './acp-model-catalog-probe'

const tempRoots: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function makeSessionSpec(options?: {
  createSessionFolder?: (
    dataDirectory: string
  ) => Promise<{ path: string; remove(): Promise<void> }>
}): AcpLaunchSpec {
  return {
    ...COPILOT_LAUNCH_SPEC,
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      inPrivateFolder: true,
      ...(options?.createSessionFolder ? { createSessionFolder: options.createSessionFolder } : {})
    }
  }
}

function makeFakeSessionConnection(options: {
  exitOnClose: boolean
  onStart: (cwd: string) => void
}) {
  const exitHandlers = new Set<() => void>()
  let exited = false
  const emitExit = (): void => {
    if (exited) {
      return
    }
    exited = true
    exitHandlers.forEach((handler) => handler())
  }
  return {
    emitExit,
    connection: {
      initialize: async () => ({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { delete: {} } }
      }),
      start: async ({ cwd }: { cwd: string }) => {
        options.onStart(cwd)
        return {
          kind: 'new' as const,
          sessionId: 'listing-session-1',
          response: {
            sessionId: 'listing-session-1',
            models: {
              currentModelId: 'claude-sonnet-5.5',
              availableModels: [{ modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' }]
            },
            configOptions: []
          }
        }
      },
      setConfigOption: async () => ({ configOptions: [] }),
      deleteSession: async () => ({}),
      close: async () => {
        if (options.exitOnClose) {
          emitExit()
        }
        return options.exitOnClose
      },
      onExit: (handler: () => void) => {
        if (exited) {
          handler()
          return
        }
        exitHandlers.add(handler)
      }
    }
  }
}

describe('createAcpModelCatalogProbe private folder cleanup', () => {
  it('awaits private folder removal before settling when the listing process has already exited without lastCloseResult', async () => {
    const dataDirectory = await makeTempDir('orca-acp-probe-exited-')
    let observedCwd = ''
    let removeStarted = false
    let removeFinished = false
    const releaseRemove = Promise.withResolvers<void>()

    const spec = makeSessionSpec({
      createSessionFolder: async (root) => {
        const folder = await acpRunFolder(join(root, 'acp-listing-sessions', 'copilot'))
        return {
          path: folder.path,
          remove: async () => {
            removeStarted = true
            await releaseRemove.promise
            await folder.remove()
            removeFinished = true
          }
        }
      }
    })

    const probe = createAcpModelCatalogProbe(spec, {
      dataDirectory,
      homePath: dataDirectory,
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/copilot',
      probeVersion: async () => ({ version: '1.0.119' }),
      connectSession: () =>
        makeFakeSessionConnection({
          exitOnClose: true,
          onStart: (cwd) => {
            observedCwd = cwd
          }
        }).connection
    })

    let settled = false
    const pending = probe(
      { variable: 'COPILOT_HOME', path: dataDirectory },
      { workspacePath: '/work/user-repo' }
    ).then((result) => {
      settled = true
      return result
    })

    await vi.waitFor(() => expect(removeStarted).toBe(true))
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(removeFinished).toBe(false)

    releaseRemove.resolve()
    await pending

    expect(removeFinished).toBe(true)
    expect(existsSync(observedCwd)).toBe(false)
  })

  it('keeps the private folder while a listing process is still running and removes it on exit', async () => {
    const dataDirectory = await makeTempDir('orca-acp-probe-running-')
    let observedCwd = ''
    let fake: ReturnType<typeof makeFakeSessionConnection> | undefined

    const probe = createAcpModelCatalogProbe(makeSessionSpec(), {
      dataDirectory,
      homePath: dataDirectory,
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/copilot',
      probeVersion: async () => ({ version: '1.0.119' }),
      connectSession: () => {
        fake = makeFakeSessionConnection({
          exitOnClose: false,
          onStart: (cwd) => {
            observedCwd = cwd
          }
        })
        return fake.connection
      }
    })

    await probe(
      { variable: 'COPILOT_HOME', path: dataDirectory },
      { workspacePath: '/work/user-repo' }
    )

    expect(observedCwd).not.toBe('')
    expect(existsSync(observedCwd)).toBe(true)

    fake!.emitExit()
    await vi.waitFor(() => expect(existsSync(observedCwd)).toBe(false))
  })

  it('defers discardSession and removes the private folder only after deferred discard finishes on exit', async () => {
    const dataDirectory = await makeTempDir('orca-acp-probe-deferred-discard-')
    let observedCwd = ''
    let fake: ReturnType<typeof makeFakeSessionConnection> | undefined
    const order: string[] = []
    let folderExistedDuringDiscard = false

    const spec: AcpLaunchSpec = {
      ...COPILOT_LAUNCH_SPEC,
      modelDiscovery: {
        kind: 'session',
        listingNamesConfiguredModel: false,
        inPrivateFolder: true,
        createSessionFolder: async (root) => {
          const folder = await acpRunFolder(join(root, 'acp-listing-sessions', 'copilot'))
          return {
            path: folder.path,
            remove: async () => {
              order.push('folder-remove')
              await folder.remove()
            }
          }
        },
        discardSession: async ({ sessionId, cwd }) => {
          folderExistedDuringDiscard = existsSync(cwd)
          order.push(`discard:${sessionId}`)
        }
      }
    }

    const probe = createAcpModelCatalogProbe(spec, {
      dataDirectory,
      homePath: dataDirectory,
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/copilot',
      probeVersion: async () => ({ version: '1.0.119' }),
      discardExitWaitMs: 10,
      connectSession: () => {
        fake = makeFakeSessionConnection({
          exitOnClose: false,
          onStart: (cwd) => {
            observedCwd = cwd
          }
        })
        return fake.connection
      }
    })

    await probe(
      { variable: 'COPILOT_HOME', path: dataDirectory },
      { workspacePath: '/work/user-repo' }
    )

    expect(order).toEqual([])
    expect(existsSync(observedCwd)).toBe(true)

    fake!.emitExit()
    await vi.waitFor(() => expect(order).toEqual(['discard:listing-session-1', 'folder-remove']))
    expect(folderExistedDuringDiscard).toBe(true)
    expect(existsSync(observedCwd)).toBe(false)
  })
})
