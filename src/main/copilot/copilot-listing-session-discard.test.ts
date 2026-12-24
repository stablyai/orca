import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { discardAcpListingSessions } from '../acp/discovery/acp-listing-session-discard'
import { acpListedModels } from '../acp/options/acp-select-choices'
import { COPILOT_LAUNCH_SPEC } from './copilot-acp-launch-spec'
import { discardCopilotListingSession } from './copilot-listing-session-discard'

const tempRoots: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function writeCopilotSession(
  accountHomePath: string,
  sessionId: string,
  workspaceYaml: string | null
): { sessionDir: string; lockPath: string } {
  const sessionState = join(accountHomePath, 'session-state')
  const sessionDir = join(sessionState, sessionId)
  const lockDir = join(sessionState, '.session-operation-locks')
  mkdirSync(sessionDir, { recursive: true })
  mkdirSync(lockDir, { recursive: true })
  if (workspaceYaml !== null) {
    writeFileSync(join(sessionDir, 'workspace.yaml'), workspaceYaml, 'utf8')
  }
  const lockPath = join(lockDir, `${sessionId}.lock`)
  writeFileSync(lockPath, '', 'utf8')
  return { sessionDir, lockPath }
}

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('discardCopilotListingSession', () => {
  const runAgent = async () => ''

  it('removes only a listing session whose workspace.yaml proves matching id and cwd', async () => {
    const accountHomePath = await makeTempDir('orca-copilot-home-')
    const listingCwd = await makeTempDir('orca copilot #1 ')
    const userCwd = await makeTempDir('orca-user-project-')

    const listingId = '11111111-2222-3333-4444-555555555555'
    const otherCwdId = '22222222-3333-4444-5555-666666666666'
    const missingYamlId = '33333333-4444-5555-6666-777777777777'
    const mismatchedId = '44444444-5555-6666-7777-888888888888'

    const listing = writeCopilotSession(
      accountHomePath,
      listingId,
      `id: ${listingId}\ncwd: '${listingCwd}'\n`
    )
    const otherCwd = writeCopilotSession(
      accountHomePath,
      otherCwdId,
      `id: ${otherCwdId}\ncwd: '${userCwd}'\n`
    )
    const missingYaml = writeCopilotSession(accountHomePath, missingYamlId, null)
    const mismatched = writeCopilotSession(
      accountHomePath,
      mismatchedId,
      `id: 99999999-aaaa-bbbb-cccc-dddddddddddd\ncwd: '${listingCwd}'\n`
    )

    for (const sessionId of [
      listingId,
      otherCwdId,
      missingYamlId,
      mismatchedId,
      '../escaped',
      'not-a-uuid'
    ]) {
      await discardCopilotListingSession({ sessionId, cwd: listingCwd, accountHomePath, runAgent })
    }

    expect(existsSync(listing.sessionDir)).toBe(false)
    expect(existsSync(listing.lockPath)).toBe(false)
    expect(existsSync(otherCwd.sessionDir)).toBe(true)
    expect(existsSync(missingYaml.sessionDir)).toBe(true)
    expect(existsSync(mismatched.sessionDir)).toBe(true)
  })

  it('matches Windows casing, separators, and extended-length prefixes in workspace.yaml', async () => {
    const accountHomePath = await makeTempDir('orca-copilot-win-')
    const listingId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const session = writeCopilotSession(
      accountHomePath,
      listingId,
      `id: ${listingId}\ncwd: '\\\\?\\C:\\Users\\Alice\\AppData\\Local\\Orca\\run-1'\n`
    )

    await discardCopilotListingSession({
      sessionId: listingId,
      cwd: 'c:/users/alice/appdata/local/orca/run-1/',
      accountHomePath,
      runAgent
    })

    expect(existsSync(session.sessionDir)).toBe(false)
    expect(existsSync(session.lockPath)).toBe(false)
  })

  it('refuses oversized workspace.yaml files and parses yaml-folded Application Support paths', async () => {
    const accountHomePath = await makeTempDir('orca-copilot-home-')
    const foldedRoot = await makeTempDir('Library Application Support orca ')
    const foldedCwd = join(
      foldedRoot,
      'Application Support',
      'orca',
      'acp-listing-sessions',
      'copilot',
      'run-1234567890-abcdef'
    )
    mkdirSync(foldedCwd, { recursive: true })
    const oversizedId = '55555555-6666-7777-8888-999999999999'
    const foldedId = '66666666-7777-8888-9999-aaaaaaaaaaaa'

    const oversized = writeCopilotSession(
      accountHomePath,
      oversizedId,
      `id: ${oversizedId}\ncwd: '${foldedCwd}'\npad: ${'x'.repeat(20 * 1024)}\n`
    )
    const foldedYaml = stringifyYaml({ id: foldedId, cwd: foldedCwd })
    // Verify the serializer actually folded the long path with spaces across lines.
    expect(foldedYaml.split('\n').some((line) => line.startsWith('  '))).toBe(true)
    const folded = writeCopilotSession(accountHomePath, foldedId, foldedYaml)

    for (const sessionId of [oversizedId, foldedId]) {
      await discardCopilotListingSession({ sessionId, cwd: foldedCwd, accountHomePath, runAgent })
    }

    expect(existsSync(oversized.sessionDir)).toBe(true)
    expect(existsSync(folded.sessionDir)).toBe(false)
  })

  it('defers listing-session discard until confirmed exit instead of racing after timeout', async () => {
    const order: string[] = []
    let onExitListener: (() => void) | null = null
    const listingProcess = {
      onExit: (listener: () => void) => {
        onExitListener = listener
      }
    }
    let resolveDeferredDone!: () => void
    const deferredDone = new Promise<void>((resolve) => {
      resolveDeferredDone = resolve
    })

    const discardedNow = await discardAcpListingSessions(
      'copilot',
      {
        kind: 'session',
        listingNamesConfiguredModel: false,
        discardSession: async ({ sessionId }) => {
          order.push(`discard:${sessionId}`)
        }
      },
      ['session-1'],
      listingProcess,
      { cwd: '/tmp/listing', accountHomePath: '/tmp/home', runAgent },
      {
        exitWaitMs: 10,
        onDeferredComplete: () => {
          order.push('folder-removed')
          resolveDeferredDone()
        }
      }
    )

    expect(discardedNow).toBe(false)
    expect(order).toEqual([])
    expect(onExitListener).not.toBeNull()

    onExitListener!()
    await deferredDone
    expect(order).toEqual(['discard:session-1', 'folder-removed'])
  })
})

describe('COPILOT_LAUNCH_SPEC model discovery', () => {
  it('deduplicates repeated auto entries in both configOptions and legacy models', () => {
    const dedupedConfig = acpListedModels(
      {
        type: 'select',
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'claude-sonnet-5.5',
        options: [
          { value: 'auto', name: 'Auto' },
          { value: 'auto', name: 'Auto', description: 'Let Copilot pick' },
          { value: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' }
        ]
      },
      null
    )
    const dedupedLegacy = acpListedModels(null, {
      currentModelId: 'claude-sonnet-5.5',
      availableModels: [
        { modelId: 'auto', name: 'Auto' },
        { modelId: 'auto', name: 'Auto', description: 'Let Copilot pick' },
        { modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' }
      ]
    })

    const expected = [
      { id: 'auto', label: 'Auto', description: 'Let Copilot pick' },
      { id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5' }
    ]
    expect(dedupedConfig).toEqual(expected)
    expect(dedupedLegacy).toEqual(expected)
  })

  it('lists models in a private folder, deduplicates auto, and discards only its listing session', async () => {
    const dataDirectory = await makeTempDir('orca-copilot-data-')
    const copilotHome = await makeTempDir('orca-copilot-acct-')
    const userSessionId = 'aaaaaaaa-1111-2222-3333-444444444444'
    const listingSessionId = 'bbbbbbbb-1111-2222-3333-444444444444'
    const userSession = writeCopilotSession(
      copilotHome,
      userSessionId,
      `id: ${userSessionId}\ncwd: '/work/user-repo'\n`
    )
    let observedCwd = ''
    let listingSessionPaths: { sessionDir: string; lockPath: string } | undefined

    const probe = createAcpModelCatalogProbe(COPILOT_LAUNCH_SPEC, {
      dataDirectory,
      homePath: '/home/test',
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/copilot',
      probeVersion: async () => ({ version: '1.0.119' }),
      connectSession: () => {
        const exitHandlers = new Set<() => void>()
        let closed = false
        return {
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { close: {}, list: {} } }
          }),
          start: async ({ cwd }) => {
            observedCwd = cwd
            listingSessionPaths = writeCopilotSession(
              copilotHome,
              listingSessionId,
              `id: ${listingSessionId}\ncwd: '${cwd}'\n`
            )
            return {
              kind: 'new' as const,
              sessionId: listingSessionId,
              response: {
                sessionId: listingSessionId,
                models: {
                  currentModelId: 'claude-sonnet-5.5',
                  availableModels: [
                    { modelId: 'auto', name: 'Auto' },
                    { modelId: 'auto', name: 'Auto', description: 'Automatic' },
                    { modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' }
                  ]
                },
                configOptions: [
                  {
                    type: 'select' as const,
                    id: 'model',
                    name: 'Model',
                    category: 'model',
                    currentValue: 'claude-sonnet-5.5',
                    options: [
                      { value: 'auto', name: 'Auto' },
                      { value: 'auto', name: 'Auto', description: 'Automatic' },
                      { value: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' }
                    ]
                  }
                ]
              }
            }
          },
          setConfigOption: async () => ({ configOptions: [] }),
          deleteSession: async () => ({}),
          close: async () => {
            closed = true
            exitHandlers.forEach((handler) => handler())
            return true
          },
          onExit: (handler: () => void) => {
            if (closed) {
              handler()
              return
            }
            exitHandlers.add(handler)
          }
        }
      }
    })

    const result = await probe(
      { variable: 'COPILOT_HOME', path: copilotHome },
      { workspacePath: '/work/user-repo' }
    )
    const folderStillExists = existsSync(observedCwd)

    expect(observedCwd).not.toBe('/work/user-repo')
    expect(result.models.map((m) => m.id)).toEqual(['auto', 'claude-sonnet-5.5'])
    expect(result.models[0]?.description).toBe('Automatic')
    expect(folderStillExists).toBe(false)
    expect(existsSync(listingSessionPaths!.sessionDir)).toBe(false)
    expect(existsSync(listingSessionPaths!.lockPath)).toBe(false)
    expect(existsSync(userSession.sessionDir)).toBe(true)
  })
})
