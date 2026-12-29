import { createReadStream } from 'node:fs'
import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { splitTranscriptStreamLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'

// Claude also appends metadata on exit, even when no turn was sent.
async function* conversationRows(path: string) {
  for await (const row of splitTranscriptStreamLines(createReadStream(path))) {
    if (!row.line) {
      continue
    }
    try {
      const entry: unknown = JSON.parse(row.line)
      if (entry && typeof entry === 'object' && !('uuid' in entry)) {
        continue
      }
    } catch {
      // Keep unrecognised lines in the comparison so a damaged file cannot hide a branch.
    }
    yield row
  }
}

async function checkPreviousTranscript(source: string, destination: string): Promise<void> {
  const current = conversationRows(source)
  try {
    for await (const { line, terminated } of conversationRows(destination)) {
      const next = await current.next()
      if (
        next.done ||
        (terminated ? next.value.line !== line : !next.value.line.startsWith(line))
      ) {
        throw new Error('The destination already has different conversation history.')
      }
    }
  } finally {
    await current.return(undefined)
  }
}

export async function carryClaudeCopyTranscript(input: {
  previousHome: string
  requireCopyTranscript?: boolean
  claudeConfigDir: string
  providerSessionId: string
  cwd?: string
  cwdBucketOnly?: boolean
}): Promise<void> {
  const find = (home: string) =>
    resolveSessionFilePath('claude', input.providerSessionId, {
      claudeProjectsDir: join(home, 'projects'),
      cwd: input.cwd,
      cwdBucketOnly: input.cwdBucketOnly,
      strictErrors: true
    })
  try {
    const source = await find(input.previousHome)
    if (!source && input.requireCopyTranscript) {
      throw new Error(`The Claude transcript is missing from ${input.previousHome}.`)
    }
    if (!source || input.previousHome === input.claudeConfigDir) {
      return
    }
    const existing = await find(input.claudeConfigDir)
    const bucket = join(input.claudeConfigDir, 'projects', basename(dirname(source)))
    const destination = existing ?? join(bucket, basename(source))
    const before = existing ? await stat(existing, { bigint: true }) : null
    if (existing) {
      if ((await realpath(source)) === (await realpath(existing))) {
        return
      }
      await checkPreviousTranscript(source, existing)
    } else {
      await mkdir(bucket, { recursive: true })
      if (!(await lstat(bucket)).isDirectory()) {
        throw new Error('The destination project folder is not a directory.')
      }
    }
    const published = await writeFileDurableIfCurrent(
      durableWriteTempPath(destination),
      destination,
      createReadStream(source),
      async () => {
        const now = await stat(destination, { bigint: true }).catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        })
        return (
          before?.ino === now?.ino && before?.size === now?.size && before?.mtimeNs === now?.mtimeNs
        )
      },
      0o600
    )
    if (!published) {
      throw new Error('The destination changed during the copy. Try again.')
    }
  } catch (error) {
    throw new AgentSessionPreSpawnError(
      new Error(`Could not copy Claude chat history. ${errorMessage(error)}`),
      { reason: 'launchPreparationFailed' }
    )
  }
}
