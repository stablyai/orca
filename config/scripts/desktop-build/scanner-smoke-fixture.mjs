import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export async function createScannerSmokeFixture(home, recordOrder) {
  const roots = {
    claudeProjectsDir: join(home, 'claude-projects'),
    claudeProfileProjectsDirs: [],
    codexSessionsDir: join(home, 'empty-codex'),
    wslHomeDirs: []
  }
  let expectedFiles = 0
  if (recordOrder) {
    // Cross the scanner's initial import threshold before profiling the first search.
    const { writeToolHeavyCorpus } =
      await import('../performance/session-search/session-search-tool-heavy-corpus.ts')
    mkdirSync(roots.claudeProjectsDir)
    const corpus = await writeToolHeavyCorpus({
      parentDir: roots.claudeProjectsDir,
      targetBytes: 4 * 1024 * 1024,
      toolShare: 0.5
    })
    expectedFiles = corpus.files.length
  }
  // Provider-specific environment overrides could point outside the isolated home.
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ORCA_BACKGROUND_LAUNCH: process.env.ORCA_BACKGROUND_LAUNCH,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: join(home, 'xdg-data'),
    XDG_CONFIG_HOME: join(home, 'xdg-config'),
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'localappdata')
  }
  return {
    roots,
    env,
    isComplete: (status) =>
      !recordOrder ||
      (status?.phase === 'current' &&
        status.filesIndexed === expectedFiles &&
        status.filesFailed === 0),
    settings: { enabled: true, historyDays: recordOrder ? null : 30 },
    query: recordOrder ? 'terminal reattach' : 'smoke-test-probe'
  }
}
