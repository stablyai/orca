import type {
  LinearConnectionStatus,
  LinearWorkspaceSelection
} from '#shared/linear/workspace-types'
import type { LinearConnectionChoice } from '#shared/linear/connection-choice'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { claudeLinearError } from '#shared/linear/claude-linear-errors'
import { errorMessage } from '#shared/errors/error-message'
import { taskProviderFailure } from '#shared/work-items/task-provider-failure'
import * as account from '../accounts/linear-account-client'
import {
  linearConnectionChoice,
  savedLinearConnectionChoice,
  saveLinearConnectionChoice
} from '../accounts/linear-connection-choice'
import {
  claudeLinearWorkspace,
  clearClaudeLinearChoice,
  readThroughClaude,
  saveClaudeLinearChoice
} from './claude-linear-source'
import { CLAUDE_LINEAR_VIEWER_ARGS, parseClaudeLinearViewer } from './claude-linear-output'

// The connection the app shows: the one the user picked, else an API key or login, else Claude's workspace.

const NOT_CONNECTED: LinearConnectionStatus = {
  connected: false,
  viewer: null,
  workspaces: [],
  activeWorkspaceId: null,
  selectedWorkspaceId: null
}

export async function getStatus(): Promise<LinearConnectionStatus> {
  const [connectionChoice, choice, workspace] = await Promise.all([
    savedLinearConnectionChoice(),
    linearConnectionChoice(),
    claudeLinearWorkspace()
  ])
  const status = {
    ...(choice === 'claude' ? NOT_CONNECTED : await account.getStatus()),
    connectionChoice
  }
  return workspace
    ? {
        ...status,
        connected: true,
        viewer: workspace,
        workspaces: [workspace],
        activeWorkspaceId: workspace.id,
        selectedWorkspaceId: workspace.id
      }
    : status
}

export async function chooseConnection(
  choice: LinearConnectionChoice
): Promise<LinearConnectionStatus> {
  await saveLinearConnectionChoice(choice)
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

let disconnects = 0
const recordQueue = new Map<'claude', Promise<void>>()
/** In turn, so a connection that was still being checked is not saved over a disconnect. */
const changeClaudeRecord = <T>(change: () => Promise<T>): Promise<T> =>
  runKeyedSerializedOperation(recordQueue, 'claude', change)

const notConnected = (): { ok: false; error: string } =>
  taskProviderFailure('linear.notConnected', 'Not connected to Linear')

export async function connectViaClaude(): ReturnType<typeof account.connect> {
  const startedAfter = disconnects
  if ((await linearConnectionChoice()) === 'apiKey') {
    return otherConnectionPicked()
  }
  try {
    const { renewClaudeLinearSession, withClaudeLinear } = await import('./claude-linear-session')
    // A fresh process sees a server or sign-in the user has just added to Claude.
    renewClaudeLinearSession()
    const { workspace } = await withClaudeLinear(async (_call, viewer) => viewer)
    return await changeClaudeRecord(async () => {
      if (disconnects !== startedAfter) {
        return notConnected()
      }
      await saveClaudeLinearChoice(workspace)
      return { ok: true, viewer: workspace, workspace }
    })
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

export async function disconnect(workspaceId?: string): Promise<void> {
  const choice = await linearConnectionChoice()
  // Also after an API key: removing it must not bring back a Claude choice made before it.
  // An agent removing its key leaves the Claude connection the user picked for Tasks.
  if (choice === 'claude' || (await savedLinearConnectionChoice()) !== 'claude') {
    disconnects += 1
    await changeClaudeRecord(clearClaudeLinearChoice)
    const { closeClaudeLinearSession } = await import('./claude-linear-session')
    closeClaudeLinearSession()
  }
  if (choice !== 'claude') {
    await account.disconnect(workspaceId)
  }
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
  const [choice, workspace] = await Promise.all([linearConnectionChoice(), claudeLinearWorkspace()])
  if (choice !== 'claude') {
    return workspace ? connectViaClaude() : account.testConnection(workspaceId)
  }
  if (!workspace) {
    return connectViaClaude()
  }
  // Settings tests on its own when it opens, so this must not move Tasks to another workspace.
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
    return { ok: false, error: errorMessage(error) }
  }
}
