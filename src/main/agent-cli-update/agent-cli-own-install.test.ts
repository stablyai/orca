import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { npmGlobalInstall } from './agent-cli-own-install'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

async function stagedInstall(segments: readonly string[], manifestName: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
  temporaryDirectories.push(root)
  const packageRoot = join(root, 'node_modules', ...segments)
  await mkdir(join(packageRoot, 'bin'), { recursive: true })
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: manifestName }))
  return join(packageRoot, 'bin', 'codex.js')
}

describe('npm global install detection', () => {
  it('resolves a scoped package from the segments inside its global node_modules boundary', async () => {
    const binary = await stagedInstall(['@openai', 'codex'], '@openai/codex')
    await expect(npmGlobalInstall(binary, 'linux')).resolves.toEqual({
      packageName: '@openai/codex',
      writable: true
    })
  })

  it('keeps the outer package of a nested platform package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
    temporaryDirectories.push(root)
    const packageRoot = join(root, 'node_modules', '@openai', 'codex')
    await mkdir(join(packageRoot, 'node_modules', '@openai', 'codex-linux-x64', 'bin'), {
      recursive: true
    })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@openai/codex' }))
    await writeFile(
      join(packageRoot, 'node_modules', '@openai', 'codex-linux-x64', 'package.json'),
      JSON.stringify({ name: '@openai/codex-linux-x64' })
    )
    const binary = join(
      packageRoot,
      'node_modules',
      '@openai',
      'codex-linux-x64',
      'bin',
      'codex.js'
    )
    await expect(npmGlobalInstall(binary, 'linux')).resolves.toEqual({
      packageName: '@openai/codex',
      writable: true
    })
  })

  it('does not classify a hoisted platform package, whose owner the path alone cannot name', async () => {
    const binary = await stagedInstall(['@openai', 'codex-linux-x64'], '@openai/codex-linux-x64')
    await expect(npmGlobalInstall(binary, 'linux')).resolves.toBeUndefined()
  })

  it('plans the stripped owner of a hoisted platform package when it is installed beside it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
    temporaryDirectories.push(root)
    const variantRoot = join(root, 'node_modules', '@openai', 'codex-linux-x64')
    const ownerRoot = join(root, 'node_modules', '@openai', 'codex')
    await mkdir(join(variantRoot, 'bin'), { recursive: true })
    await mkdir(ownerRoot, { recursive: true })
    await writeFile(
      join(variantRoot, 'package.json'),
      JSON.stringify({ name: '@openai/codex-linux-x64' })
    )
    await writeFile(join(ownerRoot, 'package.json'), JSON.stringify({ name: '@openai/codex' }))
    await expect(npmGlobalInstall(join(variantRoot, 'bin', 'codex.js'), 'linux')).resolves.toEqual({
      packageName: '@openai/codex',
      writable: true
    })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'probes the prefix bin of a lib-shaped prefix, which npm relinks on install',
    async () => {
      const prefix = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
      temporaryDirectories.push(prefix)
      const packageDirectory = join(prefix, 'lib', 'node_modules', '@openai', 'codex')
      await mkdir(join(packageDirectory, 'bin'), { recursive: true })
      await mkdir(join(prefix, 'bin'), { recursive: true })
      await writeFile(
        join(packageDirectory, 'package.json'),
        JSON.stringify({ name: '@openai/codex' })
      )
      await chmod(join(prefix, 'bin'), 0o555)
      try {
        await expect(
          npmGlobalInstall(join(packageDirectory, 'bin', 'codex.js'), 'linux')
        ).resolves.toEqual({
          packageName: '@openai/codex',
          writable: false
        })
      } finally {
        await chmod(join(prefix, 'bin'), 0o755)
      }
    }
  )

  it('does not classify a directory whose manifest disagrees with its install path', async () => {
    const binary = await stagedInstall(['@openai', 'codex'], '@other/pkg')
    await expect(npmGlobalInstall(binary, 'linux')).resolves.toBeUndefined()
  })

  it('does not classify standalone binaries as npm global packages', async () => {
    await expect(npmGlobalInstall(join(tmpdir(), 'grok'), 'linux')).resolves.toBeUndefined()
  })

  it('does not classify on Windows, where the shim lives in the prefix root', async () => {
    const binary = await stagedInstall(['@openai', 'codex'], '@openai/codex')
    await expect(npmGlobalInstall(binary, 'win32')).resolves.toBeUndefined()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports an install behind a directory it cannot write, even when node_modules itself is writable',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
      temporaryDirectories.push(root)
      const scope = join(root, 'node_modules', '@openai')
      const packageDirectory = join(scope, 'codex')
      await mkdir(join(packageDirectory, 'bin'), { recursive: true })
      await writeFile(
        join(packageDirectory, 'package.json'),
        JSON.stringify({ name: '@openai/codex' })
      )
      await chmod(scope, 0o555)
      try {
        await expect(
          npmGlobalInstall(join(packageDirectory, 'bin', 'codex.js'), 'linux')
        ).resolves.toEqual({
          packageName: '@openai/codex',
          writable: false
        })
      } finally {
        await chmod(scope, 0o755)
      }
    }
  )
})
