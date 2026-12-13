import { stageCredentialFile } from '../credentials/credential-file-io'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isBotHomeJournalFolderName } from '../../shared/bots/bot-home-folder-name'
import { botsRootFolder } from './bot-home'
import type { AgentSessionStoreMutation } from '../runtime/agent-session/records/agent-session-store-mutation'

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

export async function assertBotHomeWorkspaceNotMoving(workspaceId: string): Promise<void> {
  if (!workspaceId.startsWith('folder:')) {
    return
  }
  const move = await readBotHomeMoveJournal(botsRootFolder())
  if (move?.workspaceId === workspaceId) {
    throw new Error('This bot home is moving. Finish or roll back the move in Bot settings.')
  }
}

export async function assertBotHomePathNotMoving(folder: string): Promise<void> {
  const move = await readBotHomeMoveJournal(dirname(folder))
  if (move && [move.from, move.to].some((name) => join(dirname(folder), name) === folder)) {
    throw new Error('This bot home is moving. Finish or roll back the move in Bot settings.')
  }
}

export async function assertBotHomeMutationNotMoving(
  input: AgentSessionStoreMutation
): Promise<void> {
  if (
    input.kind === 'command' &&
    (input.command.kind === 'reserve' || input.command.kind === 'found')
  ) {
    await assertBotHomeWorkspaceNotMoving(input.command.request.location.workspaceId)
  }
}
