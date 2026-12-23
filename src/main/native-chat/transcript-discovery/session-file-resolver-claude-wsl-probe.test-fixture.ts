import files from 'node:fs/promises'
import { join } from 'node:path'

export const TEST_WSL_UNC_CLAUDE_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.claude'
export const TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT = `${TEST_WSL_UNC_CLAUDE_HOME}\\projects`
export const TEST_WSL_UNC_CLAUDE_CWD = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'

export type WslUncProjectsFsFixture = {
  localProjectsRoot: string
  failLstat: (() => Error) | null
}

export function createWslUncProjectsFsFixture(): WslUncProjectsFsFixture {
  return { localProjectsRoot: '', failLstat: null }
}

/** Map the simulated WSL UNC Claude projects root (either slash spelling) onto a local temp dir. */
export function mapWslUncProjectsPath(fixture: WslUncProjectsFsFixture, path: string): string {
  const normalized = path.replaceAll('/', '\\')
  if (normalized === TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT) {
    return fixture.localProjectsRoot
  }
  const prefix = `${TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT}\\`
  if (normalized.startsWith(prefix)) {
    return join(fixture.localProjectsRoot, ...normalized.slice(prefix.length).split('\\'))
  }
  return path
}

/** Gated FS adapter backed by real `node:fs/promises` on `fixture.localProjectsRoot`. */
export function createWslUncProjectsFsMock(fixture: WslUncProjectsFsFixture) {
  return {
    wslGatedReaddir: (dirPath: string) =>
      files.readdir(mapWslUncProjectsPath(fixture, dirPath), { withFileTypes: true }),
    wslGatedLstat: (targetPath: string) => {
      if (fixture.failLstat) {
        return Promise.reject(fixture.failLstat())
      }
      return files.lstat(mapWslUncProjectsPath(fixture, targetPath))
    }
  }
}
