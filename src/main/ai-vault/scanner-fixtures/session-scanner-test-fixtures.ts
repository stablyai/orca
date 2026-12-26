import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export function isolatedScanRoots(root: string) {
  return {
    claudeProjectsDir: join(root, 'claude-projects'),
    codebuddyProjectsDir: join(root, 'codebuddy-projects'),
    qoderProjectsDir: join(root, 'qoder-projects'),
    codexSessionsDir: join(root, 'codex-sessions'),
    geminiSessionsDir: join(root, 'gemini-sessions'),
    antigravityBrainDir: join(root, 'antigravity-brain'),
    copilotSessionsDir: join(root, 'copilot-sessions'),
    cursorProjectsDir: join(root, 'cursor-projects'),
    cursorWorkspaceStorageDir: join(root, 'cursor-workspace-storage'),
    opencodeStorageDir: join(root, 'opencode-storage'),
    // Avoid discovering the user’s real OpenCode database.
    opencodeDbPaths: [] as readonly string[],
    zcodeDbPath: join(root, 'zcode', 'db.sqlite'),
    grokSessionsDir: join(root, 'grok-sessions'),
    devinTranscriptsDir: join(root, 'devin-transcripts'),
    hermesHome: join(root, 'hermes-home'),
    rovoSessionsDir: join(root, 'rovo-sessions'),
    openclawStateDir: join(root, 'openclaw-state'),
    openclawLegacyStateDir: join(root, 'openclaw-legacy-state'),
    piSessionsDir: join(root, 'pi-sessions'),
    ompSessionsDir: join(root, 'omp-sessions'),
    primeAgentSessionsDir: join(root, 'prime-agent-sessions'),
    droidSessionsDir: join(root, 'droid-sessions'),
    droidProjectsDir: join(root, 'droid-projects'),
    clineSessionsDir: join(root, 'cline-sessions'),
    kimiSessionsDir: join(root, 'kimi-sessions'),
    dshSessionsDir: join(root, 'dsh-sessions'),
    museSessionsDir: join(root, 'muse-sessions'),
    jcodeSessionsDir: join(root, 'jcode-sessions'),
    kiroSessionsDir: join(root, 'kiro-sessions'),
    kiroV3SessionsDir: join(root, 'kiro-v3-sessions'),
    orcaJournalDbPath: join(root, 'agent-session-domain.db'),
    // Avoid discovering the user's real Vibe sessions ($VIBE_HOME / ~/.vibe).
    mistralVibeSessionsDir: join(root, 'vibe-sessions')
  }
}

export function jsonLines(records: unknown[]): string {
  return records.map((record) => JSON.stringify(record)).join('\n')
}

// Terminate records so the reader does not treat the last line as an incomplete write.
export async function writeJsonlFile(filePath: string, records: unknown[]): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, `${jsonLines(records)}\n`)
}

export async function writeAntigravityTranscript(
  brainDir: string,
  sessionId: string,
  records: unknown[]
): Promise<string> {
  const transcriptPath = join(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl')
  await writeJsonlFile(transcriptPath, records)
  return transcriptPath
}

export function writeAntigravityHistory(brainDir: string, records: unknown[]): Promise<void> {
  return writeJsonlFile(join(dirname(brainDir), 'history.jsonl'), records)
}
