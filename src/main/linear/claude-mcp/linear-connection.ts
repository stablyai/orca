import type {
  LinearConnectionStatus,
  LinearWorkspaceSelection
} from '#shared/linear/workspace-types'
import type { LinearConnectionChoice } from '#shared/linear/connection-choice'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { claudeLinearError } from '#shared/linear/claude-linear-errors'
import { errorMessage } from '#shared/errors/error-message'
import { taskProviderFailure } from '#shared/work-items/task-provider-failure'
import * as account from '../accounts/linear-account-client'
import {
  isLinearAgentCall,
  linearConnectionChoice,
  savedLinearConnectionChoice,
  saveLinearConnectionChoice
} from '../accounts/linear-connection-choice'
import {
  claudeLinearAccess,
  clearClaudeLinearChoice,
  readThroughClaude,
  saveClaudeLinearChoice,
  savedClaudeLinearWorkspace,
  withdrawClaudeLinearAccess
} from './claude-linear-source'
import { CLAUDE_LINEAR_VIEWER_ARGS, parseClaudeLinearViewer } from './claude-linear-output'

// The connection the app shows: Claude's workspace once the user picked Claude, else an API key or login.

export async function getStatus(): Promise<LinearConnectionStatus> {
  const connectionChoice = await savedLinearConnectionChoice()
  if (connectionChoice !== 'claude' || isLinearAgentCall()) {
    return { ...(await account.getStatus()), connectionChoice }
  }
  const workspace = await savedClaudeLinearWorkspace()
  return {
    connected: workspace !== null,
    viewer: workspace,
    workspaces: workspace ? [workspace] : [],
    activeWorkspaceId: workspace?.id ?? null,
    selectedWorkspaceId: workspace?.id ?? null,
    connectionChoice
  }
}

const changes = new Map<'connection', Promise<void>>()
/** Choosing, connecting and disconnecting each see what the one before them saved. */
const inTurn = <T>(change: () => Promise<T>): Promise<T> =>
  runKeyedSerializedOperation(changes, 'connection', change)

export async function chooseConnection(
  choice: LinearConnectionChoice
): Promise<LinearConnectionStatus> {
  await inTurn(async () => {
    await saveLinearConnectionChoice(choice)
    if (choice === 'apiKey') {
      await withdrawClaudeLinearAccess()
    }
  })
  return getStatus()
}

const otherConnectionPicked = (): { ok: false; error: string } =>
  taskProviderFailure(
    'linear.otherConnectionPicked',
    'Orca is set to connect to Linear another way. Change it in Settings > Integrations > Linear.'
  )

/** A key added while Claude is picked would look connected and never be used. */
export async function refuseKeyUnderClaude(): Promise<{ ok: false; error: string } | null> {
  return (await linearConnectionChoice()) === 'claude' ? otherConnectionPicked() : null
}

const notConnected = (): { ok: false; error: string } =>
  taskProviderFailure('linear.notConnected', 'Not connected to Linear')

/** Connecting is also picking Claude, so a saved workspace is never used without that pick. */
export async function connectViaClaude(): ReturnType<typeof account.connect> {
  const connected = claudeLinearAccess()
  if ((await linearConnectionChoice()) === 'apiKey') {
    return otherConnectionPicked()
  }
  try {
    const { renewClaudeLinearSession, withClaudeLinear } = await import('./claude-linear-session')
    // A fresh process sees a server or sign-in the user has just added to Claude.
    renewClaudeLinearSession()
    const { workspace } = await waitForPromiseWithSignal(
      withClaudeLinear(async (_call, viewer) => viewer, connected),
      connected
    )
    return await inTurn(async () => {
      throwIfSignalAborted(connected)
      await saveClaudeLinearChoice(workspace)
      await saveLinearConnectionChoice('claude')
      return { ok: true, viewer: workspace, workspace }
    })
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

/** Removes only the access named, or without a name all of the connection in use. */
export async function disconnect(workspaceId?: string): Promise<void> {
  if (isLinearAgentCall()) {
    return account.disconnect(workspaceId)
  }
  return inTurn(async () => {
    const ofClaude =
      (await savedLinearConnectionChoice()) === 'claude' &&
      (!workspaceId || workspaceId === (await savedClaudeLinearWorkspace())?.id)
    await (ofClaude ? clearClaudeLinearChoice() : account.disconnect(workspaceId))
    if (ofClaude || !workspaceId) {
      await withdrawClaudeLinearAccess()
    }
  })
}

export async function selectWorkspace(
  workspaceId: LinearWorkspaceSelection
): Promise<LinearConnectionStatus> {
  if ((await linearConnectionChoice()) !== 'claude') {
    await account.selectWorkspace(workspaceId)
  }
  return getStatus()
}

export async function testConnection(
  workspaceId?: string
): ReturnType<typeof account.testConnection> {
  if ((await linearConnectionChoice()) !== 'claude') {
    return account.testConnection(workspaceId)
  }
  // Settings tests on its own when it opens, so this must not connect or move to another workspace.
  try {
    const read = await readThroughClaude({ workspaceId }, null, async (call, current) => {
      const live = parseClaudeLinearViewer(await call('GetCurrentUser', CLAUDE_LINEAR_VIEWER_ARGS))
      if (live.workspace.id !== current.id) {
        throw claudeLinearError('linear.claudeOtherWorkspace')
      }
      return current
    })
    return read ? { ok: true, viewer: read, workspace: read } : notConnected()
  } catch (error) {
    // The next check then sees a sign-in the user has changed in Claude.
    const { renewClaudeLinearSession } = await import('./claude-linear-session')
    renewClaudeLinearSession()
    return { ok: false, error: errorMessage(error) }
  }
}
