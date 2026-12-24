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
import { denyAcpTextTaskPermission } from '../text-task/acp-text-task-policy'
import {
  codexCommandShells,
  lookAroundShellDecision,
  type ReadOnlySessionMode
} from '../../bots/bot-look-around-policy'
import {
  ToolCallUpdateSchema,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ToolCallContent,
  type ToolCallUpdate
} from '../generated/acp-protocol.generated'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpStructuredChild } from './children/acp-structured-child'
import { acpAgentName } from './acp-structured-agent-definitions'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'

type ToolFreeLaunch = {
  spec: AcpLaunchSpec
  toolFree?: { cwd: string }
  readOnly?: ReadOnlySessionMode
}
/** Extra argv for a tool-free run, so the session it saves lives under `folder` and is removed with it. */
export type AcpToolFreeStore = { toolFreeSessionStoreArgs?(folder: string): Promise<string[]> }
type RunRequests = Required<Pick<AcpSessionRuntimeOptions, 'onPermission' | 'onRequest'>>

const ACP_LOOK_AROUND_READ_KINDS = new Set(['read', 'search', 'think'])
const ACP_COMMAND_PREVIEW = /^\$ ([\s\S]+)$/u

function acpToolCallText(block: ToolCallContent): string | undefined {
  return block.type === 'content' && block.content.type === 'text' ? block.content.text : undefined
}

/** Extracts a shell command string from an ACP tool call's rawInput or `$ <cmd>` preview. */
function acpLookAroundToolCommand(toolCall: ToolCallUpdate): string | undefined {
  const input = toolCall.rawInput
  if (typeof input === 'string') {
    return input
  }
  if (input && typeof input === 'object') {
    for (const key of ['command', 'CommandLine', 'command_line', 'commandLine', 'cmd']) {
      const value: unknown = Object.getOwnPropertyDescriptor(input, key)?.value
      if (typeof value === 'string') {
        return value
      }
    }
  }
  const preview = toolCall.content?.map(acpToolCallText).find(Boolean)
  return preview ? ACP_COMMAND_PREVIEW.exec(preview)?.[1] : undefined
}

/** Whether an ACP tool call is permitted during a read-only Look around run. */
export function acpLookAroundToolAllowed(
  toolCall: ToolCallUpdate,
  dialect?: Pick<AcpDialect, 'normalizeToolUpdate'>
): boolean {
  const normalized = dialect?.normalizeToolUpdate?.(toolCall) ?? toolCall
  const kind = normalized.kind
  if (kind && ACP_LOOK_AROUND_READ_KINDS.has(kind)) {
    return true
  }
  if (kind === 'execute') {
    const command = acpLookAroundToolCommand(normalized)
    return lookAroundShellDecision(command, codexCommandShells()).decision === 'allow'
  }
  return false
}

/** Answers an ACP permission request during a read-only Look around run without prompting. */
export function acpLookAroundPermission(
  request: RequestPermissionRequest,
  dialect?: Pick<AcpDialect, 'normalizeToolUpdate' | 'request'>
): RequestPermissionResponse {
  if (dialect?.request?.('session/request_permission', request)) {
    return denyAcpTextTaskPermission(request)
  }
  if (acpLookAroundToolAllowed(request.toolCall, dialect)) {
    const allow = request.options.find((option) => option.kind === 'allow_once')
    if (allow) {
      return { outcome: { outcome: 'selected', optionId: allow.optionId } }
    }
  }
  return denyAcpTextTaskPermission(request)
}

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
      const composed = await part(basis, identity)
      return basis.readOnly
        ? { ...composed, launch: { ...composed.launch, readOnly: basis.readOnly } }
        : composed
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
          ...(basis.readOnly ? { readOnly: basis.readOnly } : {}),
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

/** A tool-free or read-only Look around run asks, whatever the chat chose, so a mode an agent
 *  enforces itself never approves mutations for it. Any other launch is unchanged. */
export function acpToolFreeRun<
  L extends ToolFreeLaunch & { cwd: string },
  A extends { permissionMode?: AgentChatPermissionChoice }
>(launch: L, acquire: A): { launch: L; acquire: A } {
  if (launch.toolFree) {
    return {
      launch: { ...launch, cwd: launch.toolFree.cwd },
      acquire: { ...acquire, permissionMode: 'ask' }
    }
  }
  if (launch.readOnly === 'look-around') {
    return {
      launch,
      acquire: { ...acquire, permissionMode: 'ask' }
    }
  }
  return { launch, acquire }
}

/** A tool-free run turns every permission request down; a read-only Look around run approves only
 *  allow-listed reads and denies everything else; a normal chat answers through its prompts. */
export function acpRunRequests(
  launch: ToolFreeLaunch,
  session: () => AcpStructuredChild | null,
  prompts: AcpStructuredPrompts
): RunRequests {
  if (launch.toolFree) {
    return {
      onPermission: (request) => denyAcpTextTaskPermission(request),
      onRequest: (method) => {
        throw new AcpRpcError(-32601, `${method} is unavailable in a run without tools`)
      }
    }
  }
  if (launch.readOnly === 'look-around') {
    return {
      onPermission: (request) => acpLookAroundPermission(request, launch.spec.dialect),
      onRequest: (method) => {
        throw new AcpRpcError(-32601, `${method} is unavailable in a read-only look-around run`)
      }
    }
  }
  return {
    onPermission: acpStructuredPermissionHandler(session, launch.spec, prompts),
    onRequest: (method, params, context) => prompts.handle(method, params, context)
  }
}

/** Stops a tool-free run at its first tool call, and stops a Look around run if a disallowed tool
 *  starts executing without being blocked by permission. */
export function stopAtToolWork(
  launch: ToolFreeLaunch,
  connection: Pick<AcpStructuredConnection, 'subscribe'>,
  stop: (reason: string) => void
): void {
  if (launch.toolFree) {
    const reason = `Orca stopped ${acpAgentName(launch.spec.agent)}: it tried to use a tool in a run that needs none`
    connection.subscribe((event) => {
      if (isAcpToolWork(event.kind === 'known' ? event.notification.update : event.raw.update)) {
        stop(reason)
      }
    })
    return
  }
  if (launch.readOnly !== 'look-around') {
    return
  }
  const reason = `Orca stopped ${acpAgentName(launch.spec.agent)}: it tried to run a disallowed tool in a read-only Look around run`
  const seenTools = new Map<string, Pick<ToolCallUpdate, 'kind' | 'rawInput'>>()
  connection.subscribe((event) => {
    const update = event.kind === 'known' ? event.notification.update : event.raw.update
    if (!isAcpToolWork(update)) {
      return
    }
    const parsed = ToolCallUpdateSchema.safeParse(update)
    if (!parsed.success) {
      return
    }
    const rawUpdate = parsed.data
    const prior = seenTools.get(rawUpdate.toolCallId)
    const kind = rawUpdate.kind ?? prior?.kind
    const rawInput = rawUpdate.rawInput === undefined ? prior?.rawInput : rawUpdate.rawInput
    const toolUpdate = { ...rawUpdate, kind, rawInput }
    if (toolUpdate.status === 'completed' || toolUpdate.status === 'failed') {
      seenTools.delete(rawUpdate.toolCallId)
    } else {
      seenTools.set(rawUpdate.toolCallId, { kind, rawInput })
    }
    if (
      (toolUpdate.status === 'in_progress' || toolUpdate.status === 'completed') &&
      !acpLookAroundToolAllowed(toolUpdate, launch.spec.dialect)
    ) {
      stop(reason)
    }
  })
}
