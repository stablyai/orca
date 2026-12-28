import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutomationService } from '../automation-service'
import { storeWith } from '../automation-launch.test-fixture'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import { AutomationDispatchRefusedError } from './automation-launch-runner'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

let workspace: string

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-command-workspace-store-'))
  workspace = mkdtempSync(join(tmpdir(), 'orca-command-workspace-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(workspace, { recursive: true, force: true })
})

async function runCommand(requireLiveWorkspace: () => Promise<void>) {
  const { store, automation } = await storeWith({
    prompt: '',
    command: { command: 'echo ran > marker', timeoutSeconds: 10 },
    workspaceId: `r1::${workspace}`
  })
  const service = new AutomationService(store, { requireLiveWorkspace })
  const { id } = await service.runNow(automation.id)
  const current = () => store.listAutomationRuns(automation.id).find((run) => run.id === id)
  await vi.waitFor(() => expect(current()?.status).not.toMatch(/^(pending|dispatching)$/), {
    timeout: 10_000
  })
  service.stop()
  return current()
}

it('does not run a command whose workspace is gone while its directory remains', async () => {
  const failure = automationRunFailure('targetUnavailable')
  const run = await runCommand(async () => {
    throw new AutomationDispatchRefusedError(failure)
  })

  expect(run).toMatchObject({ status: 'dispatch_failed', error: failure.error })
  expect(readdirSync(workspace)).toEqual([])
})

it('runs a command whose workspace still resolves', async () => {
  const run = await runCommand(async () => {})

  expect(run).toMatchObject({ status: 'completed' })
  expect(readdirSync(workspace)).toEqual(['marker'])
})
