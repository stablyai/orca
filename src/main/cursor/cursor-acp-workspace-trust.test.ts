import { expect, it } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from './cursor-acp-launch-spec'
import { withCursorAcpWorkspaceTrust } from './cursor-acp-workspace-trust'
import type { AcpStructuredLaunch } from '../acp/launch/acp-structured-launch-resolution'
import type {
  StructuredAgentLaunchPart,
  StructuredAgentLaunchPartResolver
} from '../runtime/agent-session/launch/structured-agent-launch-composition'
import type { StructuredChatWorkspaceTrust } from '../agent-launch/trust/agent-workspace-trust-spawn'

type Resolver = StructuredAgentLaunchPartResolver<AcpStructuredLaunch>

function cursorPart(version: string | undefined): Resolver {
  const partResult: StructuredAgentLaunchPart<AcpStructuredLaunch> = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub only fields the trust wrapper reads
    launch: {
      spec: CURSOR_LAUNCH_SPEC,
      sessionId: 's',
      command: 'cursor-agent',
      prefixArgs: [],
      args: CURSOR_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] }),
      fullAccess: false,
      resume: null,
      ...(version ? { version } : {})
    } as unknown as AcpStructuredLaunch,
    env: {},
    inheritedEnvToDelete: []
  }
  return async () => partResult
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub only basis fields the wrapper reads
const basis = {
  record: { location: { workspaceId: 'w', workspaceKind: 'repo', wslDistro: null } }
} as unknown as Parameters<Resolver>[0]

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wrapper ignores identity beyond the call signature
const identity = { sessionId: 's' } as unknown as Parameters<Resolver>[1]

const preTrust: StructuredChatWorkspaceTrust = {
  workspaceTrustSettings: () => ({ agentWorkspaceTrustEnabled: true }),
  workspaceTrustRepoDecision: () => 'pre-trust'
}

async function launchArgs(
  trust: StructuredChatWorkspaceTrust,
  version?: string
): Promise<string[]> {
  const resolved = await withCursorAcpWorkspaceTrust(cursorPart(version), trust)(basis, identity)
  return resolved.launch.args
}

it.each([undefined, '2026.12.14-abc1234'])(
  'passes --trust when pre-trust is allowed (version %s)',
  async (version) => {
    expect(await launchArgs(preTrust, version)).toEqual(['--trust', '--disable-auto-update', 'acp'])
  }
)

it('omits --trust on unified 2.x Cursor builds', async () => {
  expect(await launchArgs(preTrust, '2.0.13')).toEqual(['--disable-auto-update', 'acp'])
})

it.each([
  ['Agent Folder Trust is off', false, 'pre-trust'],
  ['the repo chose agent-asks', true, 'agent-asks']
] as const)('omits --trust when %s', async (_label, enabled, decision) => {
  const args = await launchArgs({
    workspaceTrustSettings: () => ({ agentWorkspaceTrustEnabled: enabled }),
    workspaceTrustRepoDecision: () => decision
  })
  expect(args).toEqual(['--disable-auto-update', 'acp'])
})
