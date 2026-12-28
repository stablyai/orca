import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { assertAutomationCommand } from '../../../shared/automations/launch/automation-command'
import { AutomationCreate } from '../../../shared/rpc-contract/automations/automation-params'
import { runStandaloneCommand } from './standalone-command'

const task: Automation = {
  id: 'check',
  name: 'Check',
  prompt: '',
  precheck: null,
  command: { command: 'echo ready', timeoutSeconds: 10 },
  agentId: 'codex',
  projectId: 'local',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'checkout',
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: '0 8 * * *',
  dtstart: 1,
  enabled: true,
  nextRunAt: 1,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 30,
  createdAt: 1,
  updatedAt: 1
}

it('rejects mixed or stripped command payloads instead of changing the kind of run', () => {
  const saved = AutomationCreate.parse({ ...task, workspace: 'checkout' })
  expect(saved.command).toEqual(task.command)
  expect(AutomationCreate.safeParse({ ...task, command: undefined }).success).toBe(false)
  expect(AutomationCreate.safeParse({ ...task, prompt: 'also launch an agent' }).success).toBe(
    false
  )
  expect(AutomationCreate.safeParse({ ...task, precheck: task.command }).success).toBe(false)
})

it('preserves the exit code and output of the command on scheduled and manual runs', async () => {
  const ok = await runStandaloneCommand(task, { id: 's', trigger: 'scheduled' }, tmpdir())
  expect(ok).toMatchObject({ status: 'completed', precheckResult: { exitCode: 0 } })
  expect(ok.outputSnapshot?.content.trim()).toBe('ready')
  const fail = await runStandaloneCommand(
    { ...task, command: { command: 'exit 7', timeoutSeconds: 10 } },
    { id: 'm', trigger: 'manual' },
    tmpdir()
  )
  expect(fail).toMatchObject({ status: 'dispatch_failed', precheckResult: { exitCode: 7 } })
})

it('never runs an incompatible or remote command in the local shell', async () => {
  for (const change of [
    { executionTargetType: 'ssh' },
    { workspaceMode: 'new_per_run' },
    { reuseSession: true },
    { prompt: 'agent' },
    { launchPreferences: { model: 'example' } },
    { agentArgs: '--example' }
  ] as const) {
    const result = await runStandaloneCommand(
      { ...task, ...change },
      { id: 's', trigger: 'scheduled' },
      tmpdir()
    )
    expect(result.status).toBe('dispatch_failed')
    expect(result.precheckResult).toBeUndefined()
  }
})

it('refuses launch choices at the persistence boundary, before argument projection', () => {
  expect(() =>
    assertAutomationCommand({ ...task, launchPreferences: { model: 'example' } })
  ).toThrow()
  expect(() => assertAutomationCommand({ ...task, agentArgs: '--example' })).toThrow()
})

it('does not start a command whose admission is withdrawn during preparation', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-command-admission-'))
  try {
    const result = await runStandaloneCommand(
      { ...task, command: { command: 'echo ran > marker', timeoutSeconds: 10 } },
      { id: 's', trigger: 'scheduled' },
      cwd,
      () => {
        throw new Error('The run changed before its command could start.')
      }
    )
    expect(result).toMatchObject({
      status: 'dispatch_failed',
      error: 'The run changed before its command could start.',
      precheckResult: { exitCode: null }
    })
    expect(await readdir(cwd)).toEqual([])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('rejects Windows UNC worktrees before invoking a local shell', async () => {
  const platform = process.platform
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    for (const cwd of [
      '\\\\wsl.localhost\\Ubuntu\\repo',
      '//wsl$/Ubuntu/repo',
      '\\\\host\\share\\repo'
    ]) {
      const result = await runStandaloneCommand(task, { id: 'w', trigger: 'scheduled' }, cwd)
      expect(result.status).toBe('dispatch_failed')
      expect(result.error).toContain('Windows network or WSL')
      expect(result.precheckResult).toBeUndefined()
    }
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})
