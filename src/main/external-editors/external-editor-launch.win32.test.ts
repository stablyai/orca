import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { launchExternalEditor, resolveExternalEditorLaunchSpec } from './external-editor-launch'

describe.runIf(process.platform === 'win32')('custom editor command through cmd.exe', () => {
  it('delivers a spaced workspace path as one intact argument', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-editor-launch-'))
    try {
      const workspace = join(root, 'John Smith')
      mkdirSync(workspace)
      const probe = join(root, 'probe.cmd')
      const output = join(root, 'argv.txt')
      writeFileSync(probe, `@echo %*> "${output}"\r\n`)

      await launchExternalEditor(resolveExternalEditorLaunchSpec(`"${probe}" --flag`, workspace))

      // Node's default quoting reaches cmd as --flag \"...\John Smith\", which editors split in two.
      await vi.waitFor(
        () => expect(readFileSync(output, 'utf8').trim()).toBe(`--flag "${workspace}"`),
        { timeout: 10_000 }
      )
    } finally {
      removeTreeSync(root)
    }
  })

  it('runs a quoted editor path whose last argument is also quoted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-editor-launch-'))
    try {
      const probe = join(root, 'probe.cmd')
      const output = join(root, 'argv.txt')
      writeFileSync(probe, `@echo %*> "${output}"\r\n`)

      await launchExternalEditor(
        resolveExternalEditorLaunchSpec(`"${probe}" --profile "My Work"`, 'C:\\repo')
      )

      await vi.waitFor(
        () => expect(readFileSync(output, 'utf8').trim()).toBe('--profile "My Work" C:\\repo'),
        { timeout: 10_000 }
      )
    } finally {
      removeTreeSync(root)
    }
  })

  it('preserves percent variables, ampersands, and trailing backslashes across cmd.exe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-editor-launch-'))
    try {
      const captureScript = join(root, 'capture.js')
      writeFileSync(
        captureScript,
        "require('node:fs').writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)))"
      )
      const shim = join(root, 'editor.cmd')
      writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${captureScript}" %*\r\n`)

      const targets = [
        join(root, '%USERNAME% project'),
        join(root, 'R&D %TEMP% 100%'),
        `${join(root, 'John Smith')}\\`
      ]
      for (const target of targets) {
        mkdirSync(target.replace(/\\$/, ''), { recursive: true })
      }

      for (const [index, target] of targets.entries()) {
        const output = join(root, `argv-${index}.json`)
        await launchExternalEditor(
          resolveExternalEditorLaunchSpec(`"${shim}" "${output}" --flag`, target)
        )

        await vi.waitFor(
          () => expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual(['--flag', target]),
          { timeout: 10_000 }
        )
      }
    } finally {
      removeTreeSync(root)
    }
  })
})
