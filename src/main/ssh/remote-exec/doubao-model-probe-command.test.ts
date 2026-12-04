import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { buildDoubaoModelProbeCommand } from './doubao-model-probe-command'

it('preserves model probe arguments, account environment and workspace through the host shell', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubao probe '))
  try {
    const windows = process.platform === 'win32'
    const cwd = join(root, 'work tree')
    const binary = join(root, windows ? 'model probe.cmd' : 'model probe')
    await mkdir(cwd)
    await writeFile(
      join(root, 'record.cjs'),
      "console.log(JSON.stringify([process.argv.slice(2), process.env.HOME, require('node:path').basename(process.cwd())]))"
    )
    await writeFile(
      binary,
      windows
        ? '@echo off\r\nnode "%~dp0record.cjs" %*\r\n'
        : '#!/bin/sh\nexec node "$(dirname "$0")/record.cjs" "$@"\n',
      { mode: 0o700 }
    )
    const command = buildDoubaoModelProbeCommand(process.platform, cwd, {
      binary,
      args: ["account's & profile", 'model', 'list', '--json'],
      env: { HOME: "profile's & home" }
    })
    const [program, ...args] = windows ? command.split(' ') : ['sh', '-c', command]
    const result = await runProcess({ program, args })
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual([
      ["account's & profile", 'model', 'list', '--json'],
      "profile's & home",
      'work tree'
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
