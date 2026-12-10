import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import {
  PRECHECK_IDENTITY_INVALID_ERROR,
  PRECHECK_OWNERSHIP_INVALID_ERROR,
  type AutomationPrecheckInvocation
} from '../../../shared/automations/launch/automation-precheck'
import { runAutomationRequestPrecheck } from './automation-dispatch-request'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

describe('runAutomationRequestPrecheck fail-closed validation and ownership', () => {
  let workDir: string

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-dispatch-precheck-store-'))
    workDir = mkdtempSync(join(tmpdir(), 'orca-dispatch-precheck-work-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })

  async function createDispatchingFixture() {
    const store = await createStore()
    const sentinel = join(workDir, 'S')
    const precheck = { command: `touch "${sentinel}"`, timeoutSeconds: 5 }
    store.addRepo({
      id: 'r1',
      path: workDir,
      displayName: 'test',
      badgeColor: '#fff',
      addedAt: 1
    })
    const automation = store.createAutomation({
      name: 'Scheduled check',
      prompt: 'Check',
      precheck,
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      timezoneExplicit: true,
      rrule: '0 * * * *',
      dtstart: 1_794_335_400_000
    })
    const run = store.createAutomationRun(automation, 1_794_335_400_000, 'scheduled')
    store.updateAutomationRun({ runId: run.id, status: 'dispatching', error: null })
    const resolveTarget = () => ({
      ok: true as const,
      cwd: workDir,
      repo: store.getRepos()[0]
    })
    return { store, automation, run, precheck, sentinel, resolveTarget }
  }

  it.each<{ label: string; invocation: AutomationPrecheckInvocation | null | undefined }>([
    { label: 'missing invocation', invocation: undefined },
    { label: 'null invocation', invocation: null },
    {
      label: 'NaN scheduledFor',
      invocation: { automationId: 'a1', runId: 'r1', scheduledFor: Number.NaN }
    },
    {
      label: 'non-integer scheduledFor',
      invocation: { automationId: 'a1', runId: 'r1', scheduledFor: 1.5 }
    },
    {
      label: 'negative scheduledFor',
      invocation: { automationId: 'a1', runId: 'r1', scheduledFor: -1 }
    },
    {
      label: 'scheduledFor above Date range',
      invocation: { automationId: 'a1', runId: 'r1', scheduledFor: 9_007_199_254_740_991 }
    },
    {
      label: 'empty automationId',
      invocation: { automationId: '', runId: 'r1', scheduledFor: 1_794_335_400_000 }
    },
    {
      label: 'whitespace-only runId',
      invocation: { automationId: 'a1', runId: '   ', scheduledFor: 1_794_335_400_000 }
    },
    {
      label: 'NUL in automationId',
      invocation: { automationId: 'a\0b', runId: 'r1', scheduledFor: 1_794_335_400_000 }
    },
    {
      label: 'newline in runId',
      invocation: { automationId: 'a1', runId: 'r\n1', scheduledFor: 1_794_335_400_000 }
    },
    {
      label: '257-byte ID',
      invocation: {
        automationId: 'a'.repeat(257),
        runId: 'r1',
        scheduledFor: 1_794_335_400_000
      }
    }
  ])('fails closed without spawning on $label', async ({ invocation }) => {
    const { store, precheck, sentinel, resolveTarget } = await createDispatchingFixture()
    const result = await runAutomationRequestPrecheck({
      store,
      invocation,
      precheck,
      isActive: () => true,
      matchesClaim: () => true,
      resolveTarget
    })
    expect(result).toMatchObject({
      command: precheck.command,
      exitCode: null,
      timedOut: false,
      error: PRECHECK_IDENTITY_INVALID_ERROR
    })
    expect(existsSync(sentinel)).toBe(false)
  })

  it('fails closed with fixed ownership error when inactive, removed, fenced, changed, or row state mismatches', async () => {
    const { store, automation, run, precheck, sentinel, resolveTarget } =
      await createDispatchingFixture()
    const invocation: AutomationPrecheckInvocation = {
      automationId: automation.id,
      runId: run.id,
      scheduledFor: run.scheduledFor
    }

    const expectOwnershipFailure = async (
      overrides: Partial<Parameters<typeof runAutomationRequestPrecheck>[0]> = {}
    ) => {
      const result = await runAutomationRequestPrecheck({
        store,
        invocation,
        precheck,
        isActive: () => true,
        matchesClaim: () => true,
        resolveTarget,
        ...overrides
      })
      expect(result).toMatchObject({
        command: precheck.command,
        exitCode: null,
        timedOut: false,
        error: PRECHECK_OWNERSHIP_INVALID_ERROR
      })
      expect(existsSync(sentinel)).toBe(false)
    }

    await expectOwnershipFailure({ isActive: () => false })
    await expectOwnershipFailure({ matchesClaim: () => false })
    await expectOwnershipFailure({
      invocation: { ...invocation, scheduledFor: run.scheduledFor + 60_000 }
    })

    const otherAutomation = store.createAutomation({
      name: 'Other automation',
      prompt: 'Other',
      precheck,
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      timezoneExplicit: true,
      rrule: '0 * * * *',
      dtstart: 1_794_335_400_000
    })
    await expectOwnershipFailure({
      invocation: { ...invocation, automationId: otherAutomation.id }
    })

    const manualRun = store.createAutomationRun(automation, 1_794_335_401_000, 'manual')
    store.updateAutomationRun({ runId: manualRun.id, status: 'dispatching', error: null })
    await expectOwnershipFailure({
      invocation: {
        automationId: automation.id,
        runId: manualRun.id,
        scheduledFor: manualRun.scheduledFor
      }
    })

    store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      error: 'already settled'
    })
    await expectOwnershipFailure()

    store.deleteAutomation(automation.id)
    await expectOwnershipFailure()

    // Orcad-fenced SSH automation must also fail closed without spawning or looking up SSH.
    store.addSshTarget({
      id: 'ssh-host-1',
      label: 'Remote host',
      host: 'example.test',
      port: 22,
      username: 'orca'
    })
    store.addRepo({
      id: 'ssh-r1',
      path: '/remote/repo',
      displayName: 'remote',
      badgeColor: '#fff',
      addedAt: 1,
      connectionId: 'ssh-host-1'
    })
    const sshAutomation = store.createAutomation({
      name: 'Remote check',
      prompt: 'Check',
      precheck,
      agentId: 'claude',
      projectId: 'ssh-r1',
      workspaceMode: 'existing',
      workspaceId: 'ssh-r1::wt1',
      timezone: 'UTC',
      timezoneExplicit: true,
      rrule: '0 * * * *',
      dtstart: 1_794_335_400_000
    })
    const sshRun = store.createAutomationRun(sshAutomation, 1_794_335_400_000, 'scheduled')
    store.updateAutomationRun({ runId: sshRun.id, status: 'dispatching', error: null })
    store.updateSshTarget('ssh-host-1', { orcadFence: { environmentId: 'env-1' } })

    const sshRepo = store.getRepos().find((repo) => repo.id === 'ssh-r1')
    if (!sshRepo) {
      throw new Error('Expected ssh-r1 repo in test store.')
    }
    const fencedResult = await runAutomationRequestPrecheck({
      store,
      invocation: {
        automationId: sshAutomation.id,
        runId: sshRun.id,
        scheduledFor: sshRun.scheduledFor
      },
      precheck,
      isActive: () => true,
      matchesClaim: () => true,
      resolveTarget: () => ({
        ok: true,
        cwd: '/remote/repo',
        repo: sshRepo
      })
    })
    expect(fencedResult).toMatchObject({
      command: precheck.command,
      exitCode: null,
      timedOut: false,
      error: PRECHECK_OWNERSHIP_INVALID_ERROR
    })
    expect(existsSync(sentinel)).toBe(false)
  })
})
