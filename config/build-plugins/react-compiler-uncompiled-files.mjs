import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Why: import.meta.url, not dirname — electron-vite's config bundle rewrites only the former.
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

export const UNCOMPILED_LIST = 'config/react-compiler-uncompiled-files.txt'

/** Renderer files the build leaves uncompiled; compiled, these would run differently. `#` starts a comment. */
export function reactCompilerExcludedFiles(root = REPO_ROOT) {
  return readFileSync(resolve(root, UNCOMPILED_LIST), 'utf8')
    .split('\n')
    .map((line) => line.split('#')[0].trim())
    .filter(Boolean)
}
