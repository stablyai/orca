import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { launchExternalEditor, resolveExternalEditorLaunchSpec } from './external-editor-launch'

// A custom "Open in" command with an argument runs through /bin/sh, which always spawns.
describe.runIf(process.platform !== 'win32')('custom editor command through /bin/sh', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'orca-editor-launch-'))
  afterAll(() => removeTreeSync(workspace))
  const launch = (command: string) =>
    launchExternalEditor(resolveExternalEditorLaunchSpec(command, workspace))

  it('rejects when the shell cannot find the command', async () => {
    expect(resolveExternalEditorLaunchSpec('orca-missing-xyz --new-window', workspace).kind).toBe(
      'shell'
    )
    await expect(launch('orca-missing-xyz --new-window')).rejects.toThrow()
  })

  it('still rejects a missing command without arguments, spawned directly', async () => {
    await expect(launch('orca-missing-xyz')).rejects.toThrow()
  })

  it('resolves a command that exits right away', async () => {
    await expect(launch('true --x')).resolves.toBeUndefined()
  })

  it('resolves a long-running editor within the grace, not when it exits', async () => {
    const started = Date.now()
    // `#` comments out the workspace path the launcher appends.
    await expect(launch('sleep 6 #')).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(4_000)
  })
})
