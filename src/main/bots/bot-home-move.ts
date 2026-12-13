import type { BotHomeMoveRelease } from './bot-home-move-quiescence'
import type { BotControllerDependencies } from './bot-controller'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { isBotHomeFolderName } from '../../shared/bots/bot-home-folder-name'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { renameLocalPathSerializedByDestination } from '../filesystem/destination-serialized-local-rename'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import {
  assertMovableToolsPath,
  prepareMovedBotToolCommands,
  botHomeMovePathExists,
  rebaseMovedBotOwnSkills,
  rebaseMovedBotTools
} from './bot-home-move-paths'
import {
  type BotStore,
  persistBotStore,
  requireBotStore,
  requireStoredBot
} from './bot-controller-store'
import {
  botHomeMoveJournalPath,
  clearBotHomeMoveJournal,
  readBotHomeMoveJournal,
  writeBotHomeMoveJournal,
  type BotHomeMoveJournal
} from './bot-home-move-journal'
import {
  botHomeCredentialsMoveTransaction,
  botToolCredentialsHomeMoved,
  prepareBotToolCredentialsMove
} from './bot-tool-credentials'
import { prepareBotToolCredentialsRollback } from './bot-home-move-credentials'

export type BotHomeMoveResult = { bot: Bot; move: BotHomeMoveJournal | null }
export type BotHomeMoveInput = { botId: string; folder?: string; rollback?: boolean }
type MoveHost = {
  root: string
  store: BotStore
  quiesce: (bot: Bot, homes?: readonly string[], recovery?: boolean) => Promise<BotHomeMoveRelease>
  changed: () => void
}

async function ownedHome(
  root: string,
  folder: string,
  botId: string,
  allowForeign = false
): Promise<boolean> {
  const path = join(root, folder)
  if (!(await botHomeMovePathExists(path))) {
    return false
  }
  if (
    !(await lstat(path)).isDirectory() ||
    dirname(await realpath(path)) !== (await realpath(root))
  ) {
    if (allowForeign) {
      return false
    }
    throw new Error('The bot home must be a real folder directly inside the registered bots root.')
  }
  let record: unknown
  try {
    const identity = join(path, 'bot.json')
    if (allowForeign && !(await lstat(identity)).isFile()) {
      return false
    }
    record = JSON.parse(await readFile(identity, 'utf8'))
  } catch (error) {
    if (
      allowForeign &&
      (error instanceof SyntaxError ||
        (error instanceof Error && 'code' in error && error.code === 'ENOENT'))
    ) {
      return false
    }
    throw new Error('The bot home identity file is missing or unreadable. Nothing was moved.')
  }
  if (!record || typeof record !== 'object' || !('id' in record) || record.id !== botId) {
    if (allowForeign) {
      return false
    }
    throw new Error('The folder does not belong to this bot. Nothing was moved.')
  }
  return true
}

export async function moveBotHome(
  host: MoveHost,
  input: BotHomeMoveInput
): Promise<BotHomeMoveResult> {
  const { root, store } = host
  const journalPath = botHomeMoveJournalPath(root)
  const bot = requireStoredBot(store, input.botId)
  if (input.folder === undefined && !input.rollback) {
    const move = await readBotHomeMoveJournal(root)
    return { bot, move: move?.botId === bot.id ? move : null }
  }
  return withFileTransactionLock(journalPath, async () => {
    let move = await readBotHomeMoveJournal(root)
    let createdMove = false
    if (move && move.botId !== bot.id) {
      throw new Error('Finish the other bot home move first.')
    }
    const current = requireStoredBot(store, bot.id)
    const workspace = store.getFolderWorkspaces().find((row) => row.id === bot.folderWorkspaceId)
    if (!current.paused) {
      throw new Error('Pause this bot before moving its home.')
    }
    if (!workspace || workspace.connectionId) {
      throw new Error('The registered bot home is unavailable on this host.')
    }
    if (!move) {
      if (input.rollback) {
        throw new Error('There is no interrupted move to roll back.')
      }
      const folder = input.folder ?? ''
      if (!isBotHomeFolderName(folder) || !isBotHomeFolderName(current.folder)) {
        throw new Error(
          'Use 1–80 lowercase letters and numbers with single hyphens between words. Reserved device names are unavailable.'
        )
      }
      if (folder.toLowerCase() === current.folder.toLowerCase()) {
        throw new Error('Choose a different folder name.')
      }
      if (resolve(workspace.folderPath) !== resolve(root, current.folder)) {
        throw new Error('The bot home registration changed. Reopen Bot settings.')
      }
      if (
        (await botHomeMovePathExists(join(root, folder))) ||
        store.getBots().some((row) => row.folder.toLowerCase() === folder.toLowerCase())
      ) {
        throw new Error('That folder name is already in use. Choose another name.')
      }
      if (!(await ownedHome(root, current.folder, current.id))) {
        throw new Error('The bot home folder is missing.')
      }
      createdMove = true
      move = {
        version: 1,
        botId: bot.id,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        from: current.folder,
        to: folder,
        phase: 'prepared',
        rollback: false
      }
    }
    if (
      move.workspaceId !== folderWorkspaceKey(current.folderWorkspaceId) ||
      ![move.from, move.to].includes(current.folder)
    ) {
      throw new Error('The bot registration changed during the move; recovery needs review.')
    }
    if (input.folder !== undefined && input.folder !== move.to) {
      throw new Error('Finish or roll back the interrupted move first.')
    }
    const legacyRollback = move.rollback && move.phase === 'credentials'
    const startingRollback = input.rollback && !move.rollback
    if (startingRollback) {
      move = { ...move, rollback: true }
    }
    if (!isBotHomeFolderName(move.rollback ? move.from : move.to)) {
      throw new Error('The destination name cannot be saved. Roll back the interrupted move.')
    }
    let release: BotHomeMoveRelease | undefined
    let removeFreshJournal = false
    let registrationChanged = false
    try {
      if (createdMove) {
        await writeBotHomeMoveJournal(journalPath, move, () => {
          removeFreshJournal = true
        })
      }
      release = await host.quiesce(
        current,
        [join(root, move.from), join(root, move.to)],
        !createdMove
      )
      const lease = release
      const operation = move
      return await botHomeCredentialsMoveTransaction(
        join(root, move.from),
        join(root, move.to),
        async () => {
          const fromExists = await ownedHome(root, operation.from, bot.id)
          // The rename can lose a race after staging. Never rebase the original
          // home or touch a foreign directory when only the tool copy needs undoing.
          const beforeRename =
            operation.rollback &&
            (operation.phase === 'credentials' || operation.phase === 'prepared') &&
            fromExists &&
            current.folder === operation.from &&
            resolve(workspace.folderPath) === resolve(root, operation.from)
          const toExists = await ownedHome(root, operation.to, bot.id, beforeRename)
          if (fromExists === toExists) {
            throw new Error('The move found both homes or neither home; recovery needs review.')
          }
          const savePhase = async (phase: BotHomeMoveJournal['phase']) => {
            operation.phase = phase
            await writeBotHomeMoveJournal(journalPath, operation)
          }
          // Only publish rollback intent after admission and ownership checks.
          // A staged copy may already exist in prepared. Reserve renamed for
          // recovery that must also replay the path repairs.
          if (startingRollback) {
            await savePhase(beforeRename ? 'prepared' : 'renamed')
          }
          // Older rollback journals could say 'credentials' after the reverse rename.
          // Ambiguous retries must replay path repairs before clearing the journal.
          if (beforeRename && !legacyRollback) {
            const staged = await prepareBotToolCredentialsRollback(
              join(root, operation.from),
              join(root, operation.to),
              { stagedOnly: true }
            )
            await staged?.commit()
            await clearBotHomeMoveJournal(journalPath)
            return { bot: current, move: null }
          }
          const goal = operation.rollback ? operation.from : operation.to
          const other = operation.rollback ? operation.to : operation.from
          const goalPath = join(root, goal)
          const otherPath = join(root, other)
          const needsRename = goal === operation.from ? toExists : fromExists
          if (needsRename) {
            await assertMovableToolsPath(otherPath, goalPath)
          }
          let credentials: { commit(): Promise<void> } | undefined
          const credentialsAlreadyMoved = await botToolCredentialsHomeMoved(otherPath, goalPath)
          if (operation.rollback) {
            credentials = await prepareBotToolCredentialsRollback(goalPath, otherPath, {
              stagedOnly: beforeRename
            })
          } else if (!credentialsAlreadyMoved) {
            credentials = await prepareBotToolCredentialsMove(otherPath, goalPath, true, () => {
              // A rename attempt can leave a visible copy even when the write rejects.
              removeFreshJournal = false
            })
          }
          removeFreshJournal = false
          // Preserve evidence of the forward rename before attempting its inverse.
          // A retry must still repair paths if the reverse rename is interrupted.
          await savePhase(operation.rollback || !needsRename ? 'renamed' : 'credentials')
          if (needsRename) {
            await prepareMovedBotToolCommands(otherPath)
            await renameLocalPathSerializedByDestination(otherPath, goalPath)
          }
          if (operation.phase !== 'renamed') {
            await savePhase('renamed')
          }
          await rebaseMovedBotTools(goalPath, otherPath, goalPath)
          await rebaseMovedBotOwnSkills(goalPath, otherPath)
          const next = { ...requireStoredBot(store, bot.id), folder: goal, updatedAt: Date.now() }
          store.updateFolderWorkspace(bot.folderWorkspaceId, { folderPath: goalPath })
          registrationChanged = true
          store.saveBot(next)
          await persistBotStore(store)
          await lease.rebaseLaunchDirectories(goalPath)
          await credentials?.commit()
          await savePhase('committed')
          await clearBotHomeMoveJournal(journalPath)
          registrationChanged = false
          host.changed()
          return { bot: next, move: null }
        }
      )
    } catch (error) {
      if (registrationChanged) {
        try {
          host.changed()
        } catch (noticeError) {
          console.warn(
            '[bot-home-move] Failed to notify catalog readers during recovery',
            noticeError
          )
        }
      }
      if (removeFreshJournal) {
        await clearBotHomeMoveJournal(journalPath)
      }
      throw error
    } finally {
      release?.release()
    }
  })
}

export function moveBotHomeForController(deps: BotControllerDependencies, input: BotHomeMoveInput) {
  return moveBotHome(
    {
      root: deps.botsRoot(),
      store: requireBotStore(deps.getStore()),
      quiesce: (bot, homes, recovery) => {
        if (!deps.quiesceHomeMove) {
          throw new Error('Home moves are unavailable on this host.')
        }
        return deps.quiesceHomeMove(bot, homes, recovery)
      },
      changed: () => deps.notifyBotsWritten(true)
    },
    input
  )
}
