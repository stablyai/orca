import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../bots/bot-group-session-access', async (original) => ({
  ...(await original<object>()),
  assertBotGroupSessionAccess: () => {}
}))

import { antigravityAgyOrcaAccountHome } from '../../../../../antigravity/antigravity-agy-orca-home'
import { ACP_LAUNCH_SPECS } from '../../../../../acp/launch/acp-launch-registry'
import { structuredAgentSettingsEnv } from '../../../../agent-session/environment/structured-agent-launch-env'
import { overlayEnvironmentVariables } from '../../../../../../shared/shell/launch/environment-overlay'
import { acpLaunchSpecForAccount } from '../../../../../acp/launch/acp-launch-command'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import { STRUCTURED_CLIENT } from '../protocol/structured-agent-session-rpc-client.test-fixture'
import {
  agentSessionSignInAccountEnv,
  STRUCTURED_AGENT_SESSION_SIGN_IN_ENV_METHODS
} from './structured-agent-session-sign-in-env'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

const location: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: 'w',
  workspaceKind: 'git-worktree'
}

describe('agentSessionSignInAccountEnv', () => {
  it('sets the account home exactly as the chat launch does for a home set in Settings', async () => {
    const base = { HOME: '/home/u', PATH: '/usr/bin' }
    const pinned = new Map<string, string>()
    for (const spec of ACP_LAUNCH_SPECS) {
      if (!('accountHomeVariable' in spec.account.pin)) {
        continue
      }
      const variable = spec.account.pin.accountHomeVariable
      const settings = { agentDefaultEnv: { [spec.agent]: { [variable]: '/alt/home' } } }
      const launchEnv = structuredAgentSettingsEnv(spec.agent, settings)
      const home = await spec.account.resolve({
        launchEnv: overlayEnvironmentVariables(base, launchEnv, 'linux'),
        stateDirectory: '/state'
      })
      const chatEnv = acpLaunchSpecForAccount(spec, home).account.environment(
        home,
        overlayEnvironmentVariables(base, launchEnv, 'linux')
      )
      const signInEnv = agentSessionSignInAccountEnv(spec.agent, home, launchEnv)
      expect(signInEnv[variable], spec.agent).toBe(chatEnv[variable])
      pinned.set(spec.agent, signInEnv[variable])
    }
    expect(pinned.get('kimi')).toBe('/alt/home')
    expect(pinned.get('gemini')).toBe('/alt/home')
    expect(pinned.get('goose')).toBe('/alt/home')
  })

  it("sets Pi's directory as the chat's launch does", () => {
    const home = { variable: 'PI_CODING_AGENT_DIR', path: '/alt/pi' }
    expect(agentSessionSignInAccountEnv('pi', home, {})).toEqual({
      PI_CODING_AGENT_DIR: '/alt/pi'
    })
  })

  it('leaves borrowed logins on their own home', () => {
    const none = (provider: string, home: Parameters<typeof agentSessionSignInAccountEnv>[1]) =>
      agentSessionSignInAccountEnv(provider, home, {})
    // agy's Orca home copies its login from agy's own home on every launch.
    expect(none('antigravity', antigravityAgyOrcaAccountHome('/state'))).toEqual({})
    // Setting CodeBuddy's variable to its default moves its MCP file, as its launch avoids.
    expect(
      none('codebuddy', { variable: 'CODEBUDDY_CONFIG_DIR', path: join(homedir(), '.codebuddy') })
    ).toEqual({})
  })
})

describe('agentSession.signInEnv', () => {
  afterEach(clearStructuredHostStub)

  const kimiHome = (path: string) => ({ variable: 'KIMI_CODE_HOME', path })
  type SignInRecord = Pick<AgentSessionRecord, 'provider' | 'location' | 'accountHome'>
  async function signInEnv(
    record: SignInRecord | null,
    launchAccountHome?: () => Promise<AgentSessionAccountHome>
  ) {
    const host = hostStub()
    Object.assign(host.deps.store, { getRecord: () => record })
    Object.assign(host.deps, { launchAccountHome })
    setStructuredAgentSessionHost(host)
    return call(
      'agentSession.signInEnv',
      { sessionId: 'session-1' },
      STRUCTURED_CLIENT,
      {},
      STRUCTURED_AGENT_SESSION_SIGN_IN_ENV_METHODS
    )
  }

  it("pins the next launch's home, else the record's", async () => {
    const record = { provider: 'kimi', location, accountHome: kimiHome('/saved') }
    expect(await signInEnv(record, async () => kimiHome('/next'))).toMatchObject({
      ok: true,
      result: { env: { KIMI_CODE_HOME: '/next' } }
    })
    expect(
      await signInEnv(record, async () => {
        throw new Error('unresolved')
      })
    ).toMatchObject({ ok: true, result: { env: { KIMI_CODE_HOME: '/saved' } } })
    const piRecord = {
      provider: 'pi',
      location,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: '/alt/pi' }
    }
    expect(await signInEnv(piRecord)).toMatchObject({
      ok: true,
      result: { env: { PI_CODING_AGENT_DIR: '/alt/pi' } }
    })
    expect(await signInEnv(null)).toMatchObject({ ok: true, result: { env: {} } })
  })

  it('leaves managed or system sign-ins and WSL or remote chats on their own home', async () => {
    const launchAccountHome = vi.fn(async () => kimiHome('/next'))
    const unpinned: SignInRecord[] = [
      { provider: 'claude', location, accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/c' } },
      { provider: 'codex', location, accountHome: { variable: 'CODEX_HOME', path: '/c' } },
      {
        provider: 'kimi',
        location: { ...location, wslDistro: 'Ubuntu' },
        accountHome: kimiHome('/k')
      },
      {
        provider: 'kimi',
        location: { ...location, executionHostId: 'ssh:box' },
        accountHome: kimiHome('/k')
      }
    ]
    for (const record of unpinned) {
      expect(await signInEnv(record, launchAccountHome), record.provider).toMatchObject({
        ok: true,
        result: { env: {} }
      })
    }
    expect(launchAccountHome).not.toHaveBeenCalled()
  })
})
