// The agent's preamble on an Orca Cloud workspace (projects on Orca Cloud D3, capy-parity C5): the
// names of the secrets this workspace has, never their values, in a block Orca owns inside the
// user-level instruction files Claude Code (~/.claude/CLAUDE.md, which every Orca account home
// imports) and Codex (~/.codex/AGENTS.md) read at start. Kept in step with the session env file that
// orca-sandbox-env rewrites, so a value added from a secret request or the project's settings shows
// up for the next agent. Same names-only rules as `orca secret list`.
import { watch } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { secretRequestNameRefusal } from '../../../shared/secret-request-names'
import { readSessionEnvNames, sessionEnvFilePath } from './session-env-names'

const START = '<!-- orca-cloud-secrets:start -->'
const END = '<!-- orca-cloud-secrets:end -->'
const MAX_NAMES = 100

/** Names an agent may be told about: the same rule as `orca secret list` and requests. */
export function listableSecretNames(names: Iterable<string>): string[] {
  return [...names]
    .filter((name) => secretRequestNameRefusal(name) === null)
    .sort()
    .slice(0, MAX_NAMES)
}

/** Fixed text plus validated names only; null when there is nothing to say. */
export function secretNamesBlock(names: readonly string[]): string | null {
  if (names.length === 0) {
    return null
  }
  return [
    START,
    '## Secrets in this Orca Cloud workspace',
    `These environment variables are set here: ${names.join(', ')}.`,
    'Use them by name. Never print, log or commit their values.',
    'Run `orca secret list` for the current list; ask the person for a missing one with `orca secret request NAME --reason "<why>"`.',
    END
  ].join('\n')
}

/** `text` with Orca's block replaced, added at the end, or removed (block null); the rest untouched. */
export function withSecretNamesBlock(text: string, block: string | null): string {
  const start = text.indexOf(START)
  const end = start === -1 ? -1 : text.indexOf(END, start)
  const rest =
    start === -1 || end === -1
      ? text
      : `${text.slice(0, start).replace(/\n+$/, '')}${text.slice(end + END.length).replace(/^\n+/, '\n')}`
  if (!block) {
    return rest.trim().length === 0 ? '' : rest
  }
  const trimmed = rest.replace(/\n+$/, '')
  return `${trimmed ? `${trimmed}\n\n` : ''}${block}\n`
}

async function updateFile(path: string, block: string | null): Promise<void> {
  const current = await readFile(path, 'utf8').catch(() => null)
  if (current === null && !block) {
    return
  }
  const next = withSecretNamesBlock(current ?? '', block)
  if (next !== current) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, next, 'utf8')
  }
}

type NoteDeps = {
  home: string
  envFile: string
  readNames?: () => Promise<ReadonlySet<string>>
  log?: (message: string) => void
}

/** Writes the note now and after each session env change; returns a stop function. */
export function startCloudSecretNamesNote(deps: Partial<NoteDeps> = {}): () => void {
  const uid = process.getuid?.()
  const home = deps.home ?? process.env.HOME
  const envFile = deps.envFile ?? (uid === undefined ? null : sessionEnvFilePath(uid))
  if (!home || !envFile) {
    return () => {}
  }
  const readNames = deps.readNames ?? (() => readSessionEnvNames({ uid }))
  const log = deps.log ?? console.warn
  const files = [join(home, '.claude', 'CLAUDE.md'), join(home, '.codex', 'AGENTS.md')]
  let running = false
  let again = false
  const run = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        const block = secretNamesBlock(listableSecretNames(await readNames()))
        for (const file of files) {
          // Names only in the log too: never a value.
          await updateFile(file, block).catch(() => log(`[cloud-secrets] could not update ${file}`))
        }
      } while (again)
    } finally {
      running = false
    }
  }
  void run()
  try {
    // orca-sandbox-env replaces the file by rename, so watch the directory for its name.
    const watcher = watch(dirname(envFile), { persistent: false }, (_event, name) => {
      if (!name || name === basename(envFile)) {
        void run()
      }
    })
    watcher.on('error', () => {})
    return () => watcher.close()
  } catch {
    // No session env directory yet: the start-up write is all there is until orcad restarts.
    return () => {}
  }
}
