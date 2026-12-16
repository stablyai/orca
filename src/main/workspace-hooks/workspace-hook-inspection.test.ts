import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectWorkspaceHooks } from './workspace-hook-inspection'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function writeOrcaYaml(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-yaml-inspection-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'orca.yaml'), content, 'utf-8')
  return dir
}

describe('inspectWorkspaceHooks unrecognized keys', () => {
  it('does not ask to update Orca when a broken orca.yaml uses secrets: or commands:', async () => {
    // Same invalid indentation under scripts.setup, with and without a secrets: / commands: block.
    const brokenSetup = 'scripts:\n  setup:\nbad'
    const withSecrets = await inspectWorkspaceHooks({
      path: writeOrcaYaml(`secrets:\n  - name: TOKEN\n    value: x\n${brokenSetup}`),
      kind: 'git'
    })
    const withCommands = await inspectWorkspaceHooks({
      path: writeOrcaYaml(`commands:\n  - name: build\n    run: echo hi\n${brokenSetup}`),
      kind: 'git'
    })
    const withoutKnownKeys = await inspectWorkspaceHooks({
      path: writeOrcaYaml(brokenSetup),
      kind: 'git'
    })

    expect(withSecrets.mayNeedUpdate).toBe(false)
    expect(withCommands.mayNeedUpdate).toBe(false)
    expect(withoutKnownKeys.mayNeedUpdate).toBe(false)
  })

  it('still offers an update when the file uses a key this version does not read', async () => {
    const result = await inspectWorkspaceHooks({
      path: writeOrcaYaml('futureFeature:\n  enabled: true\n'),
      kind: 'git'
    })
    expect(result.mayNeedUpdate).toBe(true)
  })
})
