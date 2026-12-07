import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { withoutDotNetBuildOutput } from './dotnet-build-output-paths'
import { readWorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-dotnet-output-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function touch(relativePath: string): Promise<void> {
  await mkdir(join(root, relativePath, '..'), { recursive: true })
  await writeFile(join(root, relativePath), '')
}

// #59539: bin/ and obj/ are only regenerable beside a .NET project; elsewhere they hold hand-written files.
test('drops bin and obj output of a folder holding a .NET project file', async () => {
  await touch('app/App.csproj')
  const kept = await withoutDotNetBuildOutput(
    root,
    ['app/bin/', 'app/obj/', 'app/bin/Debug/App.dll', 'app/src/App.cs'],
    () => false
  )
  expect(kept).toEqual(['app/src/App.cs'])
})

test('keeps bin and obj of a folder with no .NET project file', async () => {
  await touch('tools/bin/deploy.sh')
  const kept = await withoutDotNetBuildOutput(root, ['tools/bin/', 'obj/'], () => false)
  expect(kept).toEqual(['tools/bin/', 'obj/'])
})

test('an aborted scan keeps every path', async () => {
  await touch('app/App.csproj')
  const kept = await withoutDotNetBuildOutput(root, ['app/bin/'], () => true)
  expect(kept).toEqual(['app/bin/'])
})

async function ignoredBinRepo(relativePath: string, projectFile: string | null): Promise<string> {
  const path = join(root, relativePath)
  await mkdir(path, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: path })
  await writeFile(join(path, '.gitignore'), 'bin/\nobj/\n')
  if (projectFile) {
    await writeFile(join(path, projectFile), '')
  }
  await mkdir(join(path, 'bin'), { recursive: true })
  await writeFile(join(path, 'bin', 'App.dll'), 'binary')
  return path
}

test('a .NET project build output is not at risk', async () => {
  const path = await ignoredBinRepo('dotnet', 'App.csproj')
  const result = await readWorktreeAtRiskLocalFiles({ worktreePath: path, mainCheckoutPath: null })
  expect(result.paths).toEqual([])
})

test('an ignored bin without a .NET project is at risk', async () => {
  const path = await ignoredBinRepo('plain', null)
  const result = await readWorktreeAtRiskLocalFiles({ worktreePath: path, mainCheckoutPath: null })
  expect(result.paths).toEqual(['bin/'])
})
