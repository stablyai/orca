import { sleep } from '#shared/timers/sleep'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandForDelete } from '../../../codex-cli/command'
import { runCodexAppServerSession } from '../../app-server/codex-app-server-session'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'

const NAME_TIMEOUT_MS = 30_000
// Codex refuses a name until the thread's first record is on disk.
const NAME_RETRY_DELAYS_MS = [500, 2_000, 5_000] as const

const asked = new Set<string>()

/** Names a thread, even one another process runs, in the user's own home, whose list the ChatGPT app
 *  shows. A name the user chose stays. */
export async function nameCodexThread(threadId: string, name: string): Promise<void> {
  if (asked.has(threadId)) {
    return
  }
  asked.add(threadId)
  try {
    const command = await resolveCodexCommandForDelete()
    await runCodexAppServerSession(
      {
        command,
        args: [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
        cliPath: command,
        env: { CODEX_HOME: getSystemCodexHomePath() },
        timeoutMs: NAME_TIMEOUT_MS
      },
      async (rpc) => {
        for (const delay of NAME_RETRY_DELAYS_MS) {
          await sleep(delay)
          try {
            if (!hasChosenName(await rpc.request('thread/read', { threadId }))) {
              await rpc.request('thread/name/set', { threadId, name })
            }
            return
          } catch (error) {
            if (delay === NAME_RETRY_DELAYS_MS.at(-1)) {
              throw error
            }
          }
        }
      }
    )
  } catch (error) {
    asked.delete(threadId)
    console.warn('[codex] naming a worker thread failed', threadId, error)
  }
}

/** Codex's terminal names a thread after its first prompt, ending a clipped one with an ellipsis; any
 *  other name is someone's choice. */
function hasChosenName(result: unknown): boolean {
  const thread = field(result, 'thread')
  const name = field(thread, 'name')
  const preview = field(thread, 'preview')
  if (typeof name !== 'string' || !name.trim()) {
    return false
  }
  if (typeof preview !== 'string') {
    return true
  }
  const title = singleLine(name)
  const prompt = singleLine(preview)
  const automatic = title.endsWith('\u2026')
    ? prompt.startsWith(title.slice(0, -1).trimEnd())
    : title === prompt
  return !automatic
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

function singleLine(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}
