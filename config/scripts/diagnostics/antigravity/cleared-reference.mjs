import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'

function referenceLine({ role, observedAt, text }) {
  const record =
    role === 'user'
      ? {
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: `<USER_REQUEST>${text}</USER_REQUEST>`
        }
      : { source: 'MODEL', type: 'PLANNER_RESPONSE', content: text }
  const line = JSON.stringify({ ...record, created_at: new Date(observedAt).toISOString() })
  // Match AI Vault's record budget rather than silently losing a turn during import.
  if (Buffer.byteLength(line) > 10 * 1024 * 1024) {
    throw new Error('Message exceeds the AI Vault transcript limit.')
  }
  return `${line}\n`
}

function directory(parent, name) {
  const path = join(parent, name)
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error
    }
  }
  if (!lstatSync(path).isDirectory()) {
    throw new Error('Expected a directory without symlinks.')
  }
  return path
}

export function publishReference(db, file, key, messages) {
  if (basename(file) !== 'agent-session-domain.db' || !lstatSync(file).isFile()) {
    throw new Error('Choose the regular agent-session-domain.db file in your profile.')
  }
  const profile = dirname(file)
  if (!lstatSync(profile).isDirectory()) {
    throw new Error('Choose a local profile directory.')
  }
  const id = `orca-recovered-${createHash('sha256').update(JSON.stringify(key)).digest('hex')}`
  if (
    db
      .prepare('SELECT 1 FROM agent_session_records WHERE adopted_native_id=? OR session_id=?')
      .get(id, id)
  ) {
    throw new Error('Reference ID already belongs to a chat.')
  }
  const temp = join(profile, `.orca-reference-${randomUUID()}.tmp`)
  const fd = openSync(temp, 'wx', 0o600)
  let count = 0
  try {
    try {
      for (const message of messages) {
        writeFileSync(fd, referenceLine(message))
        count++
      }
    } finally {
      closeSync(fd)
    }
    const brain = ['antigravity-chat', 'antigravity-acp', 'brain'].reduce(directory, profile)
    const conversation = join(brain, id)
    mkdirSync(conversation, { mode: 0o700 })
    try {
      const logs = ['.system_generated', 'logs'].reduce(directory, conversation)
      const path = join(logs, 'transcript.jsonl')
      // Publish only the complete transcript, with no replacement of an existing file.
      linkSync(temp, path)
      return { path, messages: count }
    } catch (error) {
      // This attempt made the directory and published nothing, so a retry must find it gone.
      rmSync(conversation, { recursive: true, force: true })
      throw error
    }
  } finally {
    unlinkSync(temp)
  }
}
