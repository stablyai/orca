import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../file-write/windows-transient-lock-removal'
import {
  WINDOWS_ARGUMENT_CORPUS,
  WINDOWS_ARGUMENT_CORPUS_ENV
} from '../../../packages/process-host/src/__fixtures__/windows-argument-corpus'
import { parseWindowsHostMemory } from '../../../main/host-workloads/heavy-command-windows-memory'

const describeWindows = process.platform === 'win32' ? describe : describe.skip
describeWindows('native heavy-command alias argv', () => {
  let directory: string
  let alias: string
  let nativeLauncher: string
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-heavy-alias-'))
    const architecture = process.arch === 'arm64' ? 'arm64' : 'x64'
    const launcher = resolve('.build', 'windows-cli-launcher', architecture, 'orca.exe')
    nativeLauncher = launcher
    const built = await runProcess({
      program: process.execPath,
      args: [
        'config/scripts/native-build/windows/build-windows-cli-launcher.mjs',
        '--arch',
        architecture,
        '--output',
        launcher
      ],
      timeoutMs: 120_000
    })
    if (built.code !== 0) {
      throw new Error(built.stderr || built.stdout)
    }
    const cliDirectory = join(directory, 'cli')
    await mkdir(cliDirectory)
    const cli = join(cliDirectory, 'orca.exe')
    const record = join(cliDirectory, 'record.cjs')
    await copyFile(launcher, cli)
    await writeFile(record, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
    await writeFile(
      join(cliDirectory, 'orca-launcher.cfg'),
      `node=${process.execPath}\ncli=${record}\nuser-data=${directory}\n`
    )
    alias = join(directory, 'cargo.exe')
    await copyFile(launcher, alias)
    await writeFile(join(directory, 'cargo.heavy.cfg'), `cli=${cli}\nreal=${process.execPath}\n`)
  }, 150_000)
  afterAll(async () => {
    if (directory) {
      await removeTree(directory)
    }
  })
  it('preserves the argument corpus through the native queue handoff', async () => {
    const args = WINDOWS_ARGUMENT_CORPUS.map((entry) => entry.value)
    const result = await runProcess({
      program: alias,
      args,
      env: { ...process.env, ...WINDOWS_ARGUMENT_CORPUS_ENV },
      timeoutMs: 30_000
    })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(['work', 'wrap', '--', process.execPath, ...args])
  })
  it('reads physical and commit headroom without loading Node or Electron', async () => {
    const result = await runProcess({
      program: nativeLauncher,
      args: ['--orca-host-memory'],
      timeoutMs: 3_000
    })
    expect(result.code).toBe(0)
    const sample = parseWindowsHostMemory(result.stdout)
    expect(sample).not.toBeNull()
    expect(sample?.total).toBeGreaterThan(0)
    expect(sample?.commitTotal).toBeGreaterThan(0)
  })
  it('resolves the shell-selected executable while excluding wrapper directories', async () => {
    const selected = join(directory, 'selected')
    const wrappers = join(directory, 'heavy-command-shims', 'current')
    await mkdir(selected)
    await mkdir(wrappers, { recursive: true })
    const real = join(selected, 'cargo.exe')
    await copyFile(nativeLauncher, real)
    await writeFile(join(selected, 'cargo.ps1'), 'exit 92')
    const dynamic = join(wrappers, 'cargo.exe')
    await copyFile(nativeLauncher, dynamic)
    await writeFile(
      join(wrappers, 'cargo.heavy.cfg'),
      `cli=${join(directory, 'cli', 'orca.exe')}\nreal=${process.execPath}\ncommand=cargo\n`
    )
    const args = WINDOWS_ARGUMENT_CORPUS.map((entry) => entry.value)
    for (const [path, expected] of [
      [[wrappers, selected].join(delimiter), real],
      [wrappers, process.execPath]
    ]) {
      const result = await runProcess({
        program: dynamic,
        args,
        env: { ...process.env, PATH: path, PATHEXT: '.PS1;.EXE;.JS;.CMD' },
        timeoutMs: 30_000
      })
      expect(result.code).toBe(0)
      const forwarded: unknown[] = JSON.parse(result.stdout)
      expect(forwarded.slice(0, 3)).toEqual(['work', 'wrap', '--'])
      expect(typeof forwarded[3]).toBe('string')
      expect(String(forwarded[3]).toLowerCase()).toBe(expected?.toLowerCase())
      expect(forwarded.slice(4)).toEqual(args)
    }
  })
})
