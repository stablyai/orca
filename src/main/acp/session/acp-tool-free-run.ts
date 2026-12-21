// A tool-free ACP run (see `toolFreeSession`): ACP has no way to turn an agent's tools off, so the
// run starts in an empty folder, asks for every tool, has every request refused, and is stopped at
// its first tool call.
import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { AcpRpcError } from '../transport/acp-errors'
import { acpRunFolder } from '../launch/acp-private-temp'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpSessionRuntimeOptions } from '../protocol/acp-session-runtime-options'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { acpStructuredPermissionHandler } from '../requests/acp-structured-permission-handler'
import type { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import {
  codexCommandShells,
  lookAroundShellDecision,
  type ReadOnlySessionMode
} from '../../bots/bot-look-around-policy'
import { denyAcpTextTaskPermission } from '../text-task/acp-text-task-policy'
import { isAcpReadySession, type AcpStructuredChild } from './children/acp-structured-child'
import { acpAgentName } from './acp-structured-agent-definitions'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'

type ToolFreeLaunch = {
  spec: AcpLaunchSpec
  readOnly?: ReadOnlySessionMode | null
  toolFree?: { cwd: string }
}
/** Extra argv for a tool-free run, so the session it saves lives under `folder` and is removed with it. */
export type AcpToolFreeStore = { toolFreeSessionStoreArgs?(folder: string): Promise<string[]> }
type RunRequests = Required<Pick<AcpSessionRuntimeOptions, 'onPermission' | 'onRequest'>>

/** The agent started tool work: a tool call, or an update to one. */
export function isAcpToolWork(update: { sessionUpdate: string }): boolean {
  return update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
}

/** A tool-free launch resolves in an empty folder of its own, so files the agent's instructions
 *  are written to never land in the session's own folder; the launch's release removes it. */
export function withAcpToolFreeFolder(
  deps: { dataDirectory: string; logger?: StructuredAgentSessionLogger },
  part: StructuredAgentLaunchPartResolver<AcpStructuredLaunch>
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return async (basis, identity) => {
    if (!basis.toolFree) {
      return part(basis, identity)
    }
    const folder = await acpRunFolder(join(deps.dataDirectory, 'acp-tool-free'), deps.logger)
    let release: (() => Promise<void>) | undefined
    try {
      // Agents compare the session folder with their own resolved cwd (macOS /var is /private/var).
      const cwd = await realpath(folder.path)
      const composed = await part({ ...basis, launchDirectory: async () => cwd }, identity)
      release = composed.launch.release
      // The empty cwd isolates files, not a store the agent keeps under the user's home.
      const storeArgs = (await composed.launch.spec.toolFreeSessionStoreArgs?.(cwd)) ?? []
      const releaseAll = async (): Promise<void> => {
        try {
          await release?.()
        } finally {
          await folder.remove()
        }
      }
      return {
        ...composed,
        launch: {
          ...composed.launch,
          args: [...composed.launch.args, ...storeArgs],
          toolFree: { cwd },
          release: releaseAll
        }
      }
    } catch (error) {
      await release?.().catch(() => undefined)
      await folder.remove()
      throw error
    }
  }
}

/** A tool-free run starts in its folder and asks, whatever the chat chose, so a mode an agent
 *  enforces itself never approves for it. Any other launch is unchanged. */
export function acpToolFreeRun<
  L extends ToolFreeLaunch & { cwd: string },
  A extends { permissionMode?: AgentChatPermissionChoice }
>(launch: L, acquire: A): { launch: L; acquire: A } {
  return launch.toolFree
    ? {
        launch: { ...launch, cwd: launch.toolFree.cwd },
        acquire: { ...acquire, permissionMode: 'ask' }
      }
    : { launch, acquire }
}

function permissionAnswer(request: RequestPermissionRequest, kind: 'allow_once' | 'reject_once') {
  const option = request.options.find((entry) => entry.kind === kind)
  return option
    ? { outcome: { outcome: 'selected' as const, optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' as const } }
}

function acpLookAroundPermission(request: RequestPermissionRequest) {
  const { toolCall } = request
  const name = toolCall.name?.toLowerCase()
  if (toolCall.kind === 'read' || toolCall.kind === 'search') {
    return permissionAnswer(request, 'allow_once')
  }
  const input =
    typeof toolCall.rawInput === 'object' && toolCall.rawInput !== null
      ? toolCall.rawInput
      : undefined
  if (name === 'execute' && (toolCall.kind === 'other' || toolCall.kind === 'execute')) {
    // Released ACP reports nested shell asks as the outer script. This path follows the look prompt.
    return permissionAnswer(request, 'allow_once')
  }
  if (toolCall.kind === 'execute') {
    const command = input && 'command' in input ? input.command : undefined
    const decision = lookAroundShellDecision(command, codexCommandShells())
    return permissionAnswer(request, decision.decision === 'allow' ? 'allow_once' : 'reject_once')
  }
  return permissionAnswer(request, 'reject_once')
}

/** A tool-free run turns every permission request down and refuses every other request, since
 *  nobody is there to answer; a chat answers through its prompts. */
export function acpRunRequests(
  launch: ToolFreeLaunch,
  session: () => AcpStructuredChild | null,
  prompts: AcpStructuredPrompts
): RunRequests {
  if (launch.readOnly === 'look-around') {
    if (launch.spec.agent !== 'opencode' && launch.spec.agent !== 'opencode2') {
      throw new Error(`${launch.spec.agent} cannot run Look around with Orca's read-only policy`)
    }
    return {
      onPermission: (request) => {
        const child = session()
        if (!isAcpReadySession(child) || !child.turns.acceptsRequests) {
          return { outcome: { outcome: 'cancelled' } }
        }
        return acpLookAroundPermission(request)
      },
      onRequest: (method) => {
        throw new AcpRpcError(-32601, `${method} is unavailable during Look around`)
      }
    }
  }
  return launch.toolFree
    ? {
        onPermission: (request) => denyAcpTextTaskPermission(request),
        onRequest: (method) => {
          throw new AcpRpcError(-32601, `${method} is unavailable in a run without tools`)
        }
      }
    : {
        onPermission: acpStructuredPermissionHandler(session, launch.spec, prompts),
        onRequest: (method, params, context) => prompts.handle(method, params, context)
      }
}

const LOOK_AROUND_FORBIDDEN_WORK = new Set(['edit', 'delete', 'move', 'fetch'])

/** Stops an OpenCode look if an edit or fetch reaches the transcript despite its launch policy. */
function stopAtLookAroundForbiddenWork(
  launch: ToolFreeLaunch,
  connection: Pick<AcpStructuredConnection, 'subscribe'>,
  stop: (reason: string) => void
): void {
  if (launch.readOnly !== 'look-around') {
    return
  }
  const reason = `Orca stopped ${acpAgentName(launch.spec.agent)}: Look around attempted a write or web request`
  connection.subscribe((event) => {
    const update = event.kind === 'known' ? event.notification.update : event.raw.update
    if (
      isAcpToolWork(update) &&
      typeof update.kind === 'string' &&
      LOOK_AROUND_FORBIDDEN_WORK.has(update.kind)
    ) {
      stop(reason)
    }
  })
}

/** Stops tool-free runs at the first call and Look around runs at forbidden work. */
export function stopAtForbiddenToolWork(
  launch: ToolFreeLaunch,
  connection: Pick<AcpStructuredConnection, 'subscribe'>,
  stop: (reason: string) => void
): void {
  if (!launch.toolFree) {
    stopAtLookAroundForbiddenWork(launch, connection, stop)
    return
  }
  const reason = `Orca stopped ${acpAgentName(launch.spec.agent)}: it tried to use a tool in a run that needs none`
  connection.subscribe((event) => {
    if (isAcpToolWork(event.kind === 'known' ? event.notification.update : event.raw.update)) {
      stop(reason)
    }
  })
}
