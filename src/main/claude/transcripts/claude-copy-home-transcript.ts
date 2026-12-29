import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'

// A return to an earlier folder may replace its shorter history, never an independent branch.
async function checkPreviousTranscript(source: string, destination: string): Promise<void> {
  const current = await open(source, 'r')
  try {
    for await (const chunk of createReadStream(destination)) {
      if (!Buffer.isBuffer(chunk)) {
        throw new Error('Could not read the destination conversation.')
      }
      const bytes = Buffer.alloc(chunk.length)
      const { bytesRead } = await current.read(bytes)
      if (bytesRead !== chunk.length || !bytes.equals(chunk)) {
        throw new Error('The destination already has different conversation history.')
      }
    }
  } finally {
    await current.close()
  }
}

export async function carryClaudeCopyTranscript(input: {
  previousHome: string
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
    if (!source) {
      return
    }
    const existing = await find(input.claudeConfigDir)
    const bucket = join(input.claudeConfigDir, 'projects', basename(dirname(source)))
    const destination = existing ?? join(bucket, basename(source))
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
    await writeFileDurable(
      durableWriteTempPath(destination),
      destination,
      createReadStream(source),
      0o600
    )
  } catch (error) {
    throw new AgentSessionPreSpawnError(
      new Error(`Could not copy Claude chat history. ${errorMessage(error)}`),
      { reason: 'launchPreparationFailed' }
    )
  }
}
