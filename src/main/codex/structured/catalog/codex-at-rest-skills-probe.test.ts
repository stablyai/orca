import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import type { CodexAppServerInvocation } from '../../app-server/codex-app-server-session'
import { createCodexAtRestSkillCatalog } from './codex-at-rest-skills-probe'

// The real stamp walks the user's home skill folders.
vi.mock('./codex-skill-sources-stamp', () => ({
  createCodexSkillSourcesStamp: () => async () => 'unchanged'
}))

const PLUGIN_SKILL = 'superpowers:brainstorming'

let workspace: string

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'orca-66753-codex-skills-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

/** An app-server whose plugin sync lands after its first list, as Codex's remote plugin cache does. */
function scriptedAppServer(options: { syncDuringFirstList?: boolean; roots?: string[] } = {}) {
  const lists: unknown[] = []
  let invocation: CodexAppServerInvocation | undefined
  let synced = false
  const catalog = createCodexAtRestSkillCatalog({
    resolveWorkspacePath: async () => workspace,
    resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
    resolveEnvironment: async () => ({}),
    resolveLaunchArgs: () => [],
    ...(options.roots ? { skillRoots: async () => options.roots ?? [] } : {}),
    sleep: () => new Promise(() => {}),
    runSession: async (started, body) => {
      invocation = started
      return body({
        notify: () => {},
        request: async (method, params) => {
          if (method === 'skills/extraRoots/set') {
            // Codex reports skills/changed before it answers the roots request.
            invocation?.onNotification?.('skills/changed')
            return {}
          }
          if (method !== 'skills/list') {
            throw new Error(`unexpected ${method}`)
          }
          lists.push(params)
          const skills = synced
            ? [{ name: PLUGIN_SKILL, path: '/plugins/superpowers/brainstorming/SKILL.md' }]
            : []
          if (options.syncDuringFirstList && lists.length === 1) {
            skillsChanged()
          }
          return { data: [{ cwd: workspace, skills }] }
        }
      })
    }
  })
  const skillsChanged = (): void => {
    synced = true
    invocation?.onNotification?.('skills/changed')
  }
  return { catalog, lists, skillsChanged }
}

const record = agentSessionRecordFixture({
  sessionId: 'codex-chat',
  provider: 'codex',
  accountHome: { variable: 'CODEX_HOME', path: '/accounts/codex' }
})

const skillNames = (commands: { name: string; kind: string }[] | undefined): string[] =>
  (commands ?? []).filter((command) => command.kind === 'skill').map((command) => command.name)

describe('codex at-rest skills probe', () => {
  it('re-lists a folder when Codex reports skills/changed after its first list', async () => {
    const { catalog, lists, skillsChanged } = scriptedAppServer()
    try {
      expect(skillNames(await catalog.settled(record, 5_000, true))).toEqual([])
      skillsChanged()
      await vi.waitFor(() =>
        expect(skillNames(catalog.snapshot(record).commands)).toEqual([PLUGIN_SKILL])
      )
      expect(lists).toEqual([
        { cwds: [workspace], forceReload: true },
        { cwds: [workspace], forceReload: true }
      ])
    } finally {
      catalog.dispose()
    }
  })

  it('re-lists once the in-flight list settles when skills/changed lands during it', async () => {
    const { catalog, lists } = scriptedAppServer({ syncDuringFirstList: true })
    try {
      expect(skillNames(await catalog.settled(record, 5_000, true))).toEqual([])
      await vi.waitFor(() =>
        expect(skillNames(catalog.snapshot(record).commands)).toEqual([PLUGIN_SKILL])
      )
      expect(lists).toHaveLength(2)
    } finally {
      catalog.dispose()
    }
  })

  it('ignores the skills/changed that setting skill roots reports before any list', async () => {
    const { catalog, lists, skillsChanged } = scriptedAppServer({ roots: ['/orca/skills'] })
    try {
      await catalog.settled(record, 5_000, true)
      expect(lists).toHaveLength(1)
      for (let event = 0; event < 10; event += 1) {
        skillsChanged()
        await vi.waitFor(() => expect(catalog.snapshot(record).commandsPending).toBe(false))
      }
      // The roots event used none of the three re-lists.
      expect(lists).toHaveLength(4)
    } finally {
      catalog.dispose()
    }
  })
})
