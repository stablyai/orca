import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  temporaryDirectoryEntries,
  type TemporaryScanBudget
} from './native-chat-temporary-entry-state.ts'
import { temporaryGitCheckouts } from './native-chat-temporary-checkouts.ts'
import { isRegenerableEntry } from '../../git/worktrees/removal/regenerable-local-paths.ts'

const PACKAGE_MANIFESTS = [
  'package.json',
  'Cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Package.swift',
  'Podfile',
  'pubspec.yaml',
  'composer.json'
]
const PACKAGE_ROOTS = [
  [],
  ['mobile'],
  ['apps', '*'],
  ['packages', '*'],
  ['services', '*'],
  ['crates', '*'],
  ['native', '*'],
  ['src', 'packages', '*'],
  ['cloud', 'apps', '*'],
  ['cloud', 'packages', '*']
]

async function descend(root: string, parts: readonly string[]): Promise<string | null> {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    const info = await lstat(path).catch(() => null)
    if (
      !info?.isDirectory() ||
      info.isSymbolicLink() ||
      (await lstat(join(path, '.git')).catch(() => null))
    ) {
      return null
    }
  }
  return path
}

export async function temporaryGeneratedOutputs(
  entryPath: string,
  budget: TemporaryScanBudget,
  prove: (checkoutPath: string, outputPath: string) => Promise<boolean>
): Promise<{ path: string; checkoutPath: string }[]> {
  const outputs: { path: string; checkoutPath: string }[] = []
  for await (const checkout of temporaryGitCheckouts(entryPath, budget)) {
    const roots = new Set<string>()
    for (const pattern of PACKAGE_ROOTS) {
      const wildcard = pattern.at(-1) === '*'
      const parent = await descend(checkout, wildcard ? pattern.slice(0, -1) : pattern)
      if (!parent) {
        continue
      }
      const candidates = wildcard
        ? (await temporaryDirectoryEntries(parent, budget))
            .filter((entry) => entry.isDirectory())
            .map((entry) => join(parent, entry.name))
        : [parent]
      for (const path of candidates) {
        if (path !== checkout && (await lstat(join(path, '.git')).catch(() => null))) {
          continue
        }
        for (const manifest of PACKAGE_MANIFESTS) {
          if ((await lstat(join(path, manifest)).catch(() => null))?.isFile()) {
            roots.add(path)
            break
          }
        }
      }
    }
    for (const root of roots) {
      for (const output of await temporaryDirectoryEntries(root, budget)) {
        await budget.check()
        if (!output.isDirectory() || !isRegenerableEntry(output.name, true)) {
          continue
        }
        const path = join(root, output.name)
        const outputInfo = await lstat(path).catch(() => null)
        if (
          outputInfo?.isDirectory() &&
          !outputInfo.isSymbolicLink() &&
          (await prove(checkout, path))
        ) {
          outputs.push({ path, checkoutPath: checkout })
          if (outputs.length >= 200) {
            return outputs
          }
        }
      }
    }
  }
  return outputs
}
