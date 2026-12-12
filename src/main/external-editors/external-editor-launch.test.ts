import { expect, it } from 'vitest'
import { resolveExternalEditorLaunchSpec } from './external-editor-launch'

it('quotes the file and position as one shell argument for a configured VS Code command', () => {
  const launch = resolveExternalEditorLaunchSpec(
    'code --reuse-window',
    "/tmp/O'Brien $(draft).ts",
    { platform: 'linux', position: { line: 12, column: 3 } }
  )

  expect(launch.spawnArgs).toEqual([
    '-c',
    "code --reuse-window --goto '/tmp/O'\\''Brien $(draft).ts:12:3'"
  ])
})
