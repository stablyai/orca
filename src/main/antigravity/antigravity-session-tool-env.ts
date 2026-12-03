// Antigravity chats share one `agy acp` process per launch key, so no chat's caller identity lives
// in the server's environment. `agy` exports `ANTIGRAVITY_CONVERSATION_ID` and
// `ANTIGRAVITY_APP_DATA_DIR` to every tool shell, which `orca` reads here to recover this session.
import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_SESSION_FILES,
  SHARED_TOOL_PROCESS_SESSION_ID_PATTERN
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type { PublishSharedToolProcessSessionEnv } from '../runtime/agent-session/environment/shared-tool-process-session-env'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { antigravityUserHome } from './antigravity-chat-user-skills'

const SESSION_ID_RE = new RegExp(`^${SHARED_TOOL_PROCESS_SESSION_ID_PATTERN}$`)
const SESSION_ENV_DIR =
  SHARED_TOOL_PROCESS_SESSION_FILES.find((place) => place.homeEnv === 'ANTIGRAVITY_APP_DATA_DIR')
    ?.dir ?? 'orca-sessions'
const BOT_MARK = SHARED_TOOL_PROCESS_BOT_FIELD

const owners = new Map<string, symbol>()
const turns = new Map<string, Promise<unknown>>()

async function inFileTurn<T>(file: string, work: () => Promise<T>): Promise<T> {
  const prior = turns.get(file) ?? Promise.resolve()
  const next = prior.then(work, work)
  turns.set(file, next)
  try {
    return await next
  } finally {
    if (turns.get(file) === next) {
      turns.delete(file)
    }
  }
}

async function writeStaged(file: string, values: Readonly<Record<string, string | null>>) {
  const staged = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(staged, JSON.stringify(values), { mode: 0o600 })
  await rename(staged, file)
}

/** Matches the `ANTIGRAVITY_APP_DATA_DIR` that `agy acp` exports into tool shells. */
export function antigravitySessionAppDataDir(env: Readonly<Record<string, string>>): string {
  const explicit = env.ANTIGRAVITY_APP_DATA_DIR?.trim()
  if (explicit) {
    return explicit
  }
  const pinned = env.GEMINI_HOME?.trim()
  if (pinned && antigravityOrcaHomeFolder({ variable: 'GEMINI_HOME', path: pinned }) !== null) {
    return join(pinned, ANTIGRAVITY_ACP_HOME)
  }
  return join(antigravityUserHome(env), '.gemini', 'antigravity-cli')
}

export const publishAntigravitySessionToolEnv: PublishSharedToolProcessSessionEnv = async ({
  env,
  providerSessionId,
  values,
  live,
  mustReach
}) => {
  if (!SESSION_ID_RE.test(providerSessionId)) {
    throw new Error(
      'Antigravity named its session with characters Orca does not write to a file name'
    )
  }
  const dir = join(antigravitySessionAppDataDir(env), SESSION_ENV_DIR)
  const file = join(dir, `${providerSessionId}.json`)
  const publication = Symbol(providerSessionId)
  await inFileTurn(file, async () => {
    if (!live()) {
      return
    }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeStaged(file, mustReach ? { ...values, [BOT_MARK]: '1' } : values)
    owners.set(file, publication)
  })
  return () =>
    inFileTurn(file, async () => {
      if (owners.get(file) !== publication) {
        return
      }
      owners.delete(file)
      // A bot's shell that outlives its chat must still be refused, not run as the owner.
      await (mustReach ? writeStaged(file, { [BOT_MARK]: '1' }) : rm(file, { force: true }))
    })
}
