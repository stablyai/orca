import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { repoRoot } from './fixture-paths.mjs'

/** Read from source text: importing every fixture to list it costs gigabytes in Vite and Chromium. */
export function listSourceFixtures() {
  return globSync('src/renderer/src/**/*.fixture.tsx', { cwd: repoRoot })
    .flatMap((nativePath) => {
      const file = nativePath.replaceAll('\\', '/')
      const componentId = file
        .replace('src/renderer/src/', '')
        .replace(/^components\//, '')
        .replace(/\.fixture\.tsx$/, '')
      const source = readFileSync(path.join(repoRoot, nativePath), 'utf8')
      return [...source.matchAll(/^export const (\w+)/gm)].map((match) => ({
        id: `${componentId}:${match[1]}`,
        file
      }))
    })
    .sort((left, right) => left.id.localeCompare(right.id))
}
