import { createClaudeAccountRouting } from '../host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { vi } from 'vitest'
import { join } from 'node:path'
import { ClaudeAcquisitionRegistry } from '../../../claude/structured/claude-structured-session-state'
import { ClaudePromptRegistry } from '../../../claude/structured/permissions/claude-prompt-registry'
import { resolveClaudeAcquisitionLaunch } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
import type { ClaudeAccountRecipe } from '#shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { createQueuedMessageTestRig } from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../host/testing/structured-agent-session-host-test-data.test-fixture'

export async function setup() {
  let proof: ClaudeAccountRecipe | undefined
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (request) => {
        const acquired = await adapter.acquire(request)
        if (!proof) {
          return acquired
        }
        return {
          ...acquired,
          launchAccount: {
            kind: 'fresh',
            route: proof.route,
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: proof.home },
            accountAcquisition: { generation: acquired.acquisitionGeneration, recipe: proof }
          }
        }
      }
    })
  })
  const accounts = createClaudeAccountRouting().install(rig.root, () => rig.store)
  const overlay: Record<string, string> = {}
  const home = join(rig.root, 'personal')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  const inherited: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CODE_MANAGED_SETTINGS_PATH: rig.root
  }
  const record = rig.store.requireWritableRecord(SESSION)
  const resolve = composeStructuredLaunch(
    CLAUDE_STRUCTURED_AGENT,
    {
      store: rig.store,
      resolveWorkspacePath: async () => rig.root,
      resolveBaseEnvironment: async () => inherited,
      resolveAgentLaunchEnv: () => overlay,
      resolveAgentEnvironment: async () => ({})
    },
    claudeStructuredLaunchPart({
      resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === accounts.homeB.path
    })
  )
  const input = {
    identity: {
      sessionId: SESSION,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'claude' as const,
      providerHandle: record.providerHandleChain.at(-1)!.handle
    },
    spawnToken: 'fresh',
    targetAccount: { accountId: 'b', current: () => true }
  }

  const dispose = async () => {
    accounts.uninstall()
    await rig.dispose()
  }
  return {
    rig,
    accounts,
    overlay,
    inherited,
    resolve,
    input,
    dispose,
    report: (recipe: ClaudeAccountRecipe) => {
      proof = recipe
    }
  }
}

export async function captureSpawn(
  resolveLaunch: Awaited<ReturnType<typeof setup>>['resolve'],
  request: Parameters<typeof resolveLaunch>[0]
) {
  const acquisitions = new ClaudeAcquisitionRegistry()
  return resolveClaudeAcquisitionLaunch({
    input: { ...request, fence: 1 },
    deps: { resolveLaunch },
    sessions: new Map(),
    acquisitions,
    exits: new Map(),
    ...acquisitions.start(SESSION, new ClaudePromptRegistry()),
    callbacks: {
      publish: () => {},
      deliver: () => {},
      emit: () => {},
      recordExitEnding: () => {},
      handleExit: () => {},
      finishClose: () => {},
      settleExit: async () => {}
    }
  })
}
