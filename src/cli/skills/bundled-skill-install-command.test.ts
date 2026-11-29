import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installBundledSkills,
  previewBundledSkillInstall,
  type BundledSkillServiceInput
} from '../../main/skills/bundled-skill-install/bundled-skill-installation'
import { localBundledSkillInput } from '../../main/skills/bundled-skill-install/bundled-skill-local-host'
import type {
  BundledSkillInstallResult,
  BundledSkillOp,
  BundledSkillOpOutcome,
  BundledSkillPlan
} from '../../shared/skills/bundled/bundled-skill-plan'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

vi.mock('../../main/skills/bundled-skill-install/bundled-skill-installation', () => ({
  installBundledSkills: vi.fn(),
  previewBundledSkillInstall: vi.fn()
}))
vi.mock('../../main/skills/bundled-skill-install/bundled-skill-local-host', () => ({
  localBundledSkillInput: vi.fn()
}))

const HOME = '/fixture-home'
const PROFILE = `${HOME}/orca-profile`
const NAME = 'orca-cli'
const SHARED = `${HOME}/.agents/skills/${NAME}`
const CLAUDE = `${HOME}/.claude/skills/${NAME}`
const CURSOR = `${HOME}/.cursor/skills/${NAME}`
const BACKUP = `${HOME}/.agents/.orca-skill-backups/${NAME}-backup`
const LEFTOVER = `${HOME}/.agents/skills/.${NAME}.orca-old-fixture`
const FOLDER = { kind: 'folder', entries: ['SKILL.md:file'], skillDigest: '1'.repeat(64) } as const
const EDITED_FOLDER = {
  ...FOLDER,
  entries: ['SKILL.md:file', 'agents:directory'],
  treeDigest: '4'.repeat(64)
}

const sharedUpdate: BundledSkillOp = {
  kind: 'update',
  path: SHARED,
  role: 'shared',
  agents: [],
  observed: FOLDER,
  content: 'files',
  cleanup: []
}
const agentLink: BundledSkillOp = {
  kind: 'link',
  path: CLAUDE,
  role: 'agent',
  agents: ['claude'],
  observed: { kind: 'absent' },
  content: 'link',
  linkTarget: SHARED,
  requires: SHARED,
  cleanup: []
}
const sharedReplace: BundledSkillOp = { ...sharedUpdate, kind: 'replace', observed: EDITED_FOLDER }
const agentReplace: BundledSkillOp = { ...agentLink, kind: 'replace', observed: EDITED_FOLDER }
const blockedCopy: BundledSkillOp = {
  kind: 'leave',
  path: CURSOR,
  role: 'agent',
  agents: ['cursor'],
  observed: FOLDER,
  reason: 'unwritable',
  cleanup: []
}

function planFor(ops: readonly BundledSkillOp[]): BundledSkillPlan {
  return {
    scope: 'global',
    homeDirectory: HOME,
    planDigest: '2'.repeat(64),
    skills: ops.length === 0 ? [] : [{ name: NAME, digest: '3'.repeat(64), ops }]
  }
}

function outcome(
  { kind, path }: BundledSkillOp,
  fields: Partial<Omit<BundledSkillOpOutcome, 'kind' | 'path'>> = {}
): BundledSkillOpOutcome {
  return { kind, path, status: 'done', ...fields }
}

function resultFor(...ops: BundledSkillOpOutcome[]): BundledSkillInstallResult {
  return { scope: 'global', skills: [{ name: NAME, status: 'ran', ops }] }
}

let previousExitCode: typeof process.exitCode

beforeEach(() => {
  previousExitCode = process.exitCode
  // Orca-managed shells can inherit this; the real handler rejects forwarded invocations.
  vi.stubEnv('ORCA_CLI_CWD', undefined)
  vi.stubEnv('ORCA_USER_DATA_PATH', PROFILE)
  vi.mocked(localBundledSkillInput).mockReset()
  vi.mocked(previewBundledSkillInstall).mockReset()
  vi.mocked(installBundledSkills).mockReset()
})

afterEach(() => {
  process.exitCode = previousExitCode
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function run(
  verb: 'update' | 'install',
  plan: BundledSkillPlan,
  result: BundledSkillInstallResult,
  { force = false, json = true, dryRun = false } = {}
): Promise<string> {
  const installedOnly = verb === 'update'
  const selection = { names: [NAME], ...(force && { force: 'all' as const }) }
  const input: BundledSkillServiceInput = {
    destination: { scope: 'global', homeDirectory: HOME },
    stateDirectory: `${PROFILE}/skill-installs`,
    agents: ['claude', 'cursor'],
    ...selection,
    ...(installedOnly && { installedOnly: true })
  }
  vi.mocked(localBundledSkillInput).mockResolvedValue(input)
  vi.mocked(previewBundledSkillInstall).mockResolvedValue(plan)
  vi.mocked(installBundledSkills).mockResolvedValue(result)
  const client = new RuntimeClient(PROFILE, undefined, null, null, 'orca')
  const runtimeCall = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected RPC'))
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const flags = new Map<string, string | boolean>([
    ['skill', NAME],
    ['agent', 'claude,cursor']
  ])
  if (force) {
    flags.set('force', true)
  }
  if (dryRun) {
    flags.set('dry-run', true)
  }

  await dispatch(['skills', verb], { flags, client, cwd: HOME, json })

  expect(vi.mocked(localBundledSkillInput).mock.calls).toEqual([
    [
      {
        userDataPath: PROFILE,
        destination: { scope: 'global', homeDirectory: expect.any(String) },
        agents: ['claude', 'cursor'],
        selection: { ...selection, installedOnly }
      }
    ]
  ])
  expect(vi.mocked(previewBundledSkillInstall).mock.calls).toEqual([[input]])
  expect(vi.mocked(installBundledSkills).mock.calls).toEqual(
    dryRun ? [] : [[input, plan.planDigest]]
  )
  expect(runtimeCall).not.toHaveBeenCalled()
  expect(stdout).toHaveBeenCalledTimes(1)
  return String(stdout.mock.calls[0]?.[0])
}

describe('bundled skill CLI results', () => {
  const mixedPlan = planFor([sharedReplace, agentReplace, blockedCopy])
  const mixedResult = resultFor(
    outcome(sharedReplace, { backupPath: BACKUP, backupPaths: [BACKUP] }),
    outcome(agentReplace, {
      status: 'failed',
      error: 'EXDEV',
      backupRefusal: { path: CLAUDE, source: 'in-place' }
    }),
    outcome(blockedCopy, { reason: 'unwritable' })
  )

  it('counts the published Replace while keeping the failure and both custody paths', async () => {
    const text = await run('update', mixedPlan, mixedResult, { force: true })

    expect(process.exitCode).toBe(1)
    expect(JSON.parse(text)).toEqual({
      executed: true,
      scope: 'global',
      planDigest: mixedPlan.planDigest,
      plan: mixedPlan,
      result: mixedResult,
      summary: {
        changedCount: 1,
        ok: false,
        exitCode: 1,
        leftAloneCount: 1,
        skills: [
          {
            name: NAME,
            text: 'Needs attention',
            line: "Needs attention · 1 skipped: Orca can't write to this folder",
            leftAlone: [
              { path: CURSOR, code: 'unwritable', reason: "Orca can't write to this folder" }
            ]
          }
        ]
      },
      notInstalled: []
    })
  })

  it('keeps plain-text mixed outcomes and custody lines', async () => {
    const text = await run('update', mixedPlan, mixedResult, { force: true, json: false })

    expect(process.exitCode).toBe(1)
    expect(text).toContain(`${NAME}: Needs attention`)
    expect(text).toContain(`${SHARED}: Updated.`)
    expect(text).toContain(`Old copy moved to ${BACKUP}`)
    expect(text).toContain(`kept as is at ${CLAUDE}`)
  })

  it('leaves the dry-run JSON envelope free of execution results', async () => {
    const text = await run('update', mixedPlan, mixedResult, { force: true, dryRun: true })

    expect(process.exitCode).toBe(previousExitCode)
    expect(JSON.parse(text)).toEqual({
      executed: false,
      scope: 'global',
      planDigest: mixedPlan.planDigest,
      plan: mixedPlan,
      notInstalled: []
    })
  })

  it('counts a skill once through the registered install handler', async () => {
    const sharedWrite: BundledSkillOp = {
      ...sharedUpdate,
      kind: 'write',
      observed: { kind: 'absent' }
    }
    const plan = planFor([sharedWrite, agentLink])
    const result = resultFor(outcome(sharedWrite), outcome(agentLink))
    const text = await run('install', plan, result)

    expect(process.exitCode).toBe(0)
    expect(JSON.parse(text)).toMatchObject({
      result,
      summary: { changedCount: 1, ok: true, exitCode: 0, skills: [{ text: 'Installed' }] }
    })
  })

  it('counts a publishing op that later failed while preserving its refusal', async () => {
    const result = resultFor(
      outcome(sharedUpdate, {
        status: 'failed',
        error: 'EXDEV',
        contentApplied: true,
        strandedPath: LEFTOVER,
        backupRefusal: { path: LEFTOVER, source: 'moved-aside' }
      })
    )
    const text = await run('update', planFor([sharedUpdate]), result)

    expect(process.exitCode).toBe(1)
    expect(JSON.parse(text)).toMatchObject({
      result,
      summary: { changedCount: 1, ok: false, exitCode: 1, skills: [{ text: 'Needs attention' }] }
    })
  })

  it.each([false, true])(
    'reports restore and independent publication (published: %s)',
    async (published) => {
      const restore: BundledSkillOp = {
        kind: 'restore',
        path: SHARED,
        role: 'shared',
        agents: [],
        cleanup: [],
        observed: { kind: 'absent' },
        restoreFrom: { path: LEFTOVER, observed: FOLDER }
      }
      const agentUpdate: BundledSkillOp = {
        ...sharedUpdate,
        path: CLAUDE,
        role: 'agent',
        agents: ['claude']
      }
      const ops = published ? [restore, agentUpdate] : [restore]
      const result = resultFor(...ops.map((op) => outcome(op)))
      const text = await run('update', planFor(ops), result)

      expect(process.exitCode).toBe(0)
      expect(JSON.parse(text)).toMatchObject({
        result,
        summary: {
          changedCount: Number(published),
          ok: true,
          exitCode: 0,
          skills: [{ text: 'Needs attention' }]
        }
      })
    }
  )

  it('keeps a completed cleanup backup without counting a kept copy as published', async () => {
    const keep: BundledSkillOp = {
      kind: 'keep',
      path: SHARED,
      role: 'shared',
      agents: [],
      observed: FOLDER,
      cleanup: [{ action: 'backup', path: LEFTOVER, observed: EDITED_FOLDER }]
    }
    const result = resultFor(outcome(keep, { backupPath: BACKUP, backupPaths: [BACKUP] }))
    const text = await run('update', planFor([keep]), result)

    expect(process.exitCode).toBe(0)
    expect(JSON.parse(text)).toMatchObject({
      result,
      summary: { changedCount: 0, ok: true, exitCode: 0, skills: [{ text: 'No change' }] }
    })
  })

  it('keeps a completed backup but counts zero when publication failed and its link was skipped', async () => {
    const replace: BundledSkillOp = {
      ...sharedReplace,
      cleanup: [{ action: 'backup', path: LEFTOVER, observed: EDITED_FOLDER }]
    }
    const result = resultFor(
      outcome(replace, {
        status: 'failed',
        error: 'EXDEV',
        backupPath: BACKUP,
        backupPaths: [BACKUP],
        backupRefusal: { path: SHARED, source: 'in-place' }
      }),
      outcome(agentLink, { status: 'skipped' })
    )
    const text = await run('update', planFor([replace, agentLink]), result, { force: true })

    expect(process.exitCode).toBe(1)
    expect(JSON.parse(text)).toMatchObject({
      result,
      summary: { changedCount: 0, ok: false, exitCode: 1, skills: [{ text: 'Needs attention' }] }
    })
  })

  it('keeps a zero count and existing skip information when no skills are installed', async () => {
    const result: BundledSkillInstallResult = { scope: 'global', skills: [] }
    const text = await run('update', planFor([]), result)

    expect(process.exitCode).toBe(0)
    expect(JSON.parse(text)).toMatchObject({
      result,
      summary: { changedCount: 0, ok: true, exitCode: 0, skills: [] },
      notInstalled: [NAME]
    })
  })
})
