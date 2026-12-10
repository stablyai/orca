import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { botOwnSkillFolders } from '../../../bots/bot-own-skills'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  composeStructuredLaunchRead,
  type StructuredAgentLaunchSources
} from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { PI_RPC_AGENT } from '../../rpc-agent-definition'
import { buildPiRpcLaunch } from './rpc-launch'
import { piRpcLaunchPart } from './rpc-launch-resolution'

vi.mock('../../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: () => true
}))

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-launch-skill-dirs-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeSkill(folder: string, name: string): Promise<void> {
  await mkdir(join(folder, name), { recursive: true })
  await writeFile(
    join(folder, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\nSteps.\n`,
    'utf8'
  )
}

async function botChatSkillArgs(readOnly: ReadOnlySessionMode | null): Promise<string[]> {
  const args = await botChatLaunchArgs(readOnly)
  return args.flatMap((arg, index) => (args[index - 1] === '--skill' ? [arg] : []))
}

/** `copyArgs`: the chat runs as an agent copy with these saved Arguments. */
async function botChatLaunchArgs(
  readOnly: ReadOnlySessionMode | null,
  copyArgs?: string[]
): Promise<string[]> {
  const home = join(root, 'bot-home')
  await writeSkill(join(home, 'skills'), 'mac-control')
  const record = agentSessionRecordFixture({
    sessionId: 'pi-bot-chat',
    provider: 'pi',
    accountHome: { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'pi-account') },
    ...(copyArgs ? { agentCopy: 'pi.verbose' } : {})
  })
  const sources: StructuredAgentLaunchSources = {
    store: {
      selectWritableRecord: () => ({ kind: 'writable', record }),
      requireWritableRecord: () => record,
      pinLaunchDirectory: async () => record
    },
    resolveWorkspacePath: async () => home,
    resolveBaseEnvironment: async () => ({ PATH: '' }),
    resolveAgentEnvironment: async () => ({ PATH: '' }),
    readOnlySession: () => readOnly,
    prepareVisuals: async () => ({
      folder: join(root, 'scratch'),
      skill: { skillsRoot: join(root, 'visuals/skills'), pluginDir: join(root, 'visuals') }
    }),
    resolveOwnSkills: () => botOwnSkillFolders(home),
    ...(copyArgs
      ? {
          resolveAgentCopyLaunch: () => ({
            launchEnv: {},
            commandSettings: {},
            launchArgs: copyArgs,
            resolveCommand: () => ({ command: join(root, 'bin', 'pi'), prefixArgs: [] })
          })
        }
      : {}),
    resolveLinkedSkills: async () => ({
      root: {
        skillsRoot: join(root, 'linked/skills'),
        pluginDir: join(root, 'linked'),
        linksOut: true
      },
      projects: [
        {
          name: 'app',
          repoPath: join(root, 'app'),
          skills: [
            {
              name: 'deploy',
              description: 'Deploy the app',
              skillFile: join(root, 'app/.claude/skills/deploy/SKILL.md')
            }
          ]
        }
      ]
    })
  }
  const read = composeStructuredLaunchRead(
    PI_RPC_AGENT,
    sources,
    piRpcLaunchPart({
      resolveCommand: () => join(root, 'bin', 'pi'),
      probeVersion: async () => ({ version: '1.8.0' }),
      ensureBackgroundWorkBridge: async () => null,
      dataDirectory: join(root, 'data')
    })
  )
  const launch = await read({
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: 'pi',
    providerHandle: null
  })
  return buildPiRpcLaunch(launch).args
}

describe('Pi bot chat launch skill folders', () => {
  it("passes each of the bot's own skills/<name> folders between the visuals and linked roots", async () => {
    expect(await botChatSkillArgs(null)).toEqual([
      join(root, 'visuals/skills'),
      await realpath(join(root, 'bot-home/skills/mac-control')),
      join(root, 'linked/skills')
    ])
  })

  it('gives a reply-only run no skill folders', async () => {
    expect(await botChatSkillArgs('reply-only')).toEqual([])
  })
})

describe('Pi chat launch as an agent copy', () => {
  it("passes the copy's saved Arguments, and none for the agent's own chat", async () => {
    expect(await botChatLaunchArgs(null, ['--verbose'])).toContain('--verbose')
    expect(await botChatLaunchArgs(null)).not.toContain('--verbose')
  })
})
