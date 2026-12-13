import { stageCredentialFile } from '../credentials/credential-file-io'
import { readFile, rm, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isBotHomeJournalFolderName } from '../../shared/bots/bot-home-folder-name'
import { botsRootFolder } from './bot-home'
import type { AgentSessionStoreMutation } from '../runtime/agent-session/records/agent-session-store-mutation'

import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'

const Folder = lazyZodSchema(() => z.string().refine(isBotHomeJournalFolderName))
const Journal = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    botId: z.string().min(1),
    workspaceId: z.string().min(1),
    from: Folder,
    to: Folder,
    rollback: z.boolean().default(false),
    phase: z.enum(['prepared', 'credentials', 'renamed', 'committed'])
  })
)
export type BotHomeMoveJournal = z.infer<typeof Journal>

export const botHomeMoveJournalPath = (root: string): string =>
  join(root, '.orca-bot-home-move.json')

export async function writeBotHomeMoveJournal(
  path: string,
  move: BotHomeMoveJournal,
  onPublished?: () => void
) {
  // Publish immutable admission information before the first phase. A damaged
  // phase record must never be replayed from this copy.
  if (onPublished) {
    await stageCredentialFile(`${path}.scope`, JSON.stringify(move), {
      durable: true,
      createDirectory: true,
      requirePrivateWindowsFile: true
    })
  }
  await stageCredentialFile(path, `${JSON.stringify(move)}\n`, {
    durable: true,
    createDirectory: true,
    requirePrivateWindowsFile: true,
    onPublished
  })
}

export async function readBotHomeMoveJournal(root: string): Promise<BotHomeMoveJournal | null> {
  try {
    return Journal.parse(JSON.parse(await readFile(botHomeMoveJournalPath(root), 'utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw new Error('The bot home move record needs repair; no home was moved.', { cause: error })
  }
}

export async function clearBotHomeMoveJournal(path: string) {
  await unlink(path)
  await rm(`${path}.scope`, { force: true })
}

async function admissionScope(root: string) {
  try {
    return await readBotHomeMoveJournal(root)
  } catch (error) {
    // Older moves without a readable scope still fail closed. Check the
    // primary again in case a different move started during this read.
    const scope = await readFile(`${botHomeMoveJournalPath(root)}.scope`, 'utf8')
      .then((text) => Journal.parse(JSON.parse(text)))
      .catch(() => null)
    if (!scope) {
      throw error
    }
    return readBotHomeMoveJournal(root).catch(() => scope)
  }
}

export async function assertBotHomeWorkspaceNotMoving(workspaceId: string): Promise<void> {
  if (!workspaceId.startsWith('folder:')) {
    return
  }
  const move = await admissionScope(botsRootFolder())
  if (move?.workspaceId === workspaceId) {
    throw new Error('This bot home is moving. Finish or roll back the move in Bot settings.')
  }
}

export async function assertBotHomePathNotMoving(folder: string): Promise<void> {
  const move = await admissionScope(dirname(folder))
  if (move && [move.from, move.to].some((name) => join(dirname(folder), name) === folder)) {
    throw new Error('This bot home is moving. Finish or roll back the move in Bot settings.')
  }
}

export async function assertBotHomeMutationNotMoving(
  input: AgentSessionStoreMutation,
  records?: ReadonlyMap<string, AgentSessionRecord>
): Promise<void> {
  if (
    input.kind === 'command' &&
    (input.command.kind === 'reserve' || input.command.kind === 'found')
  ) {
    await assertBotHomeWorkspaceNotMoving(input.command.request.location.workspaceId)
  }
  if (input.kind === 'record' && input.command.kind === 'launch-directory') {
    const record = records?.get(input.sessionId)
    if (record) {
      await assertBotHomeWorkspaceNotMoving(record.location.workspaceId)
    }
  }
}
