import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_CLI_ENV,
  SHARED_TOOL_PROCESS_SESSION_FILES,
  SHARED_TOOL_PROCESS_SESSION_ID_PATTERN
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../shared/agent-launch/environment/structured-session-marker'
import type { RuntimeClient } from './client'
import { resolveHermesActiveProfileHome } from '../../shared/hermes/hermes-active-profile-home'
import { RuntimeClientError } from './connection/types'

/** This host's answer for a token: `{ env }`, the session's identity, or `{ env: null }`. */
export async function tradeSessionToolToken(
  client: Pick<RuntimeClient, 'call'>,
  token: string
): Promise<unknown> {
  return (await client.call('agentSession.toolCaller', { token }, { timeoutMs: 10_000 })).result
}

type PublishedSessionEntry = {
  record: Record<string, unknown>
  readsTokenFromFile: boolean
}

/** Reads published session files matching this process's shared-tool-process session env. */
async function readPublishedSessions(env: NodeJS.ProcessEnv): Promise<PublishedSessionEntry[]> {
  const entries: PublishedSessionEntry[] = []
  for (const place of SHARED_TOOL_PROCESS_SESSION_FILES) {
    const given = env[place.homeEnv]?.trim() || join(homedir(), ...place.defaultHome.split('/'))
    // Hermes root homes run their active profile, where Orca published the session.
    const homes =
      place.homeEnv === 'HERMES_HOME'
        ? [...new Set([given, await resolveHermesActiveProfileHome(given)])]
        : [given]
    for (const name of place.sessionIdEnvs) {
      const sessionId = env[name]?.trim()
      if (
        !sessionId ||
        !new RegExp(`^${SHARED_TOOL_PROCESS_SESSION_ID_PATTERN}$`).test(sessionId)
      ) {
        continue
      }
      for (const home of homes) {
        const file = await readFile(join(home, place.dir, `${sessionId}.json`), 'utf-8').catch(
          () => null
        )
        const published: unknown = file ? safeJson(file) : null
        if (isRecord(published)) {
          entries.push({ record: published, readsTokenFromFile: place.readsTokenFromFile })
        }
      }
    }
  }
  return entries
}

/** Applies this session's CLI routing env from its published file before trading the token,
 *  so stale routing inherited from a shared process never points `orca` at another runtime. */
function applyPublishedSessionCliEnv(
  env: NodeJS.ProcessEnv,
  published: Record<string, unknown> | undefined
): void {
  if (!published) {
    return
  }
  for (const key of SHARED_TOOL_PROCESS_CLI_ENV) {
    if (!(key in published)) {
      continue
    }
    const value = published[key]
    if (value === null) {
      delete env[key]
    } else if (typeof value === 'string') {
      env[key] = value
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** A chat whose tools run in a process other chats share carries a token in place of its identity:
 *  trade it with this host once, before anything reads the identity. Without an answer the command
 *  runs nothing: as no one it would pass as the owner, past a bot's own limits. */
export async function adoptSessionToolCaller(
  env: NodeJS.ProcessEnv,
  trade: (token: string) => Promise<unknown>
): Promise<void> {
  let token = env[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV]?.trim()
  const entries = await readPublishedSessions(env)
  let matched = token
    ? entries.find((entry) => entry.record[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV] === token)?.record
    : undefined
  if (!token && env[ORCA_STRUCTURED_SESSION_ENV] === '1') {
    for (const entry of entries) {
      if (!entry.readsTokenFromFile) {
        continue
      }
      const fileToken = readNonEmptyString(entry.record[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV])
      if (fileToken) {
        token = fileToken
        matched = entry.record
        break
      }
    }
  }
  if (!token) {
    if (entries.some((entry) => entry.record[SHARED_TOOL_PROCESS_BOT_FIELD] === '1')) {
      throw new RuntimeClientError(
        'session_tool_caller_missing',
        "This bot's tool ran without its Orca identity (its chat closed, or Orca's plugin stopped serving it), so it ran nothing. Start a new chat with the bot."
      )
    }
    return
  }
  // Load the session's CLI routing env before trading the token so the local client connects to this session's Orca.
  applyPublishedSessionCliEnv(env, matched)
  // The token stays: a CLI that runs itself again (packaged re-entry) trades it again.
  // The shared process's own identity is whichever chat started it.
  for (const key of CALLER_IDENTITY_ENV) {
    delete env[key]
  }
  const answer = await trade(token).catch((error: unknown) => {
    throw new RuntimeClientError(
      'session_tool_caller_unavailable',
      `Orca could not confirm which chat ran this command, so it ran nothing: ${error instanceof Error ? error.message : String(error)}`
    )
  })
  const caller = isRecord(answer) && isRecord(answer.env) ? answer.env : null
  if (!caller) {
    throw new RuntimeClientError(
      'session_tool_caller_ended',
      "This command's chat process has ended in Orca (the chat closed or restarted, or Orca did), so it ran nothing. Run it again from the chat."
    )
  }
  for (const key of CALLER_IDENTITY_ENV) {
    const value = caller[key]
    if (typeof value === 'string' && value.length > 0) {
      env[key] = value
    }
  }
}
