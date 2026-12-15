import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { runEphemeralVmRecipeStart } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import { VM_HANDLERS } from './vm'

vi.mock('../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner', () => ({
  runEphemeralVmRecipeStart: vi.fn(),
  runEphemeralVmRecipeCleanup: vi.fn()
}))

let repoPath = ''

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
  rmSync(repoPath, { recursive: true, force: true })
})

it('does not split an emoji at the transcript head/tail or remediation tail cuts', async () => {
  repoPath = mkdtempSync(join(tmpdir(), 'orca-vm-doctor-'))
  writeFileSync(
    join(repoPath, 'orca.yaml'),
    'environmentRecipes:\n  - id: vm1\n    name: VM\n    create: create-vm\n    destroy: none\n'
  )
  const a7999 = 'a'.repeat(7_999)
  const c7999 = 'c'.repeat(7_999)
  const d499 = 'd'.repeat(499)
  vi.mocked(runEphemeralVmRecipeStart).mockResolvedValue({
    ok: false,
    context: { repoPath, recipeId: 'vm1' },
    stdout: `${a7999}😀${'b'.repeat(100)}😀${c7999}`,
    stderr: `😀${d499}`,
    exitCode: 1,
    signal: null,
    error: 'create failed'
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await VM_HANDLERS['vm recipe doctor']!({
    flags: new Map<string, string | boolean>([
      ['recipe-id', 'vm1'],
      ['repo-path', repoPath],
      ['provision', true]
    ]),
    client: new RuntimeClient('/tmp/orca-unused', 1_000, null, null),
    cwd: repoPath,
    json: true
  })

  const result = JSON.parse(String(log.mock.calls[0]?.[0]))
  expect(result.provisionTranscript.provision.stdout).toBe(
    `${a7999}\n…[104 chars omitted]…\n${c7999}`
  )
  expect(result.checks.at(-1).remediation).toBe(
    `Check recipe output. Last captured output: ${d499}`
  )
})
