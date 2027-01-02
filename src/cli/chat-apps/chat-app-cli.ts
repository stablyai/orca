// Shared CLI engine for per-app chat commands (`orca slack`, `orca lark`, ...): dispatch, attach, and errors.
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { ConnectorActionArgs } from '#shared/connector-action-contract'
import { isRefOf } from '#shared/connector-place-names'
import {
  CHAT_APPS,
  CORE_CHAT_VERBS,
  isLocalChatAppSource,
  wrongSourceRefusal,
  type ChatAppSource,
  type CoreChatVerb
} from '#shared/connectors/chat-app-registry'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  localFile,
  newPostId,
  refuseOutWithoutDownload,
  saveDownload,
  uploadArgs,
  uploadFile
} from '../slack/slack-action-files'
import { coreChatActionArgs, readMessageText, type CoreNonAttachVerb } from './chat-app-args'
import {
  formatCoreActionResult,
  formatSaved,
  refViewLine,
  type ActionResult,
  type RefView
} from './chat-app-format'

export {
  coreChatActionArgs,
  formatCoreActionResult,
  readMessageText,
  refViewLine,
  type ActionResult,
  type RefView
}

// The host retries an unavailable cloud itself, waiting out Retry-After.
const ACT_TIMEOUT_MS = 180_000
// The host itself uploads a local file, and may try a refused picture again as a document.
const LOCAL_FILE_TIMEOUT_MS = 600_000

export type ActResponse =
  | { ok: true; result: ActionResult }
  | {
      ok: false
      refusal: string
      message: string
      reason?: string
      scope?: string
      data?: unknown
    }

export type ChatActParams = {
  sessionId: string
  source?: ChatAppSource | 'plugin'
  verb: string
  ref?: string
  args: ConnectorActionArgs
}

type ChatAppCliRegistration<ExtraVerb extends string = never> = {
  readonly source: ChatAppSource
  readonly command: string
  readonly verbs: readonly CoreChatVerb[]
  readonly extraVerbs?: readonly ExtraVerb[]
  readonly refOf?: (
    verb: CoreNonAttachVerb | ExtraVerb,
    flags: HandlerContext['flags'],
    refFlag: 'ref' | 'query'
  ) => string | undefined
  readonly actionArgs?: (
    verb: CoreNonAttachVerb | ExtraVerb,
    flags: HandlerContext['flags'],
    cwd: string
  ) => Promise<ConnectorActionArgs>
  readonly attachMode?: 'direct-upload' | 'local-file'
  readonly attach?: CommandHandler
  readonly formatFindLine?: (view: RefView) => string
  readonly formatResult?: (verb: CoreChatVerb | ExtraVerb, result: ActionResult) => string
  readonly explainRefusal?: (
    params: ChatActParams,
    failure: Extract<ActResponse, { ok: false }>
  ) => RuntimeClientError | null
}

function isCoreChatVerb(verb: string): verb is CoreChatVerb {
  return CORE_CHAT_VERBS.some((entry) => entry === verb)
}

function isCoreNonAttachVerb(verb: string): verb is CoreNonAttachVerb {
  return verb !== 'attach' && isCoreChatVerb(verb)
}

function refuseWrongSource(
  source: ChatAppSource,
  input: string | undefined,
  options?: { findsNames: boolean }
): void {
  const refusal = wrongSourceRefusal(source, input, options)
  if (refusal !== null) {
    throw new RuntimeClientError(refusal.code, refusal.message)
  }
}

function notBotSessionMessage(command: string): string {
  return `This isn't a bot's chat. \`orca ${command}\` acts as a bot: run it from a bot's chat or one of its automation runs.`
}

export function botSessionIdFor(command: string): string {
  const sessionId = readInjectedAgentSessionId()
  if (!sessionId) {
    throw new RuntimeClientError('not_a_bot_session', notBotSessionMessage(command))
  }
  return sessionId
}

/** One scoped connector.act call; a refusal from host or source is thrown in words a bot acts on. */
export async function callChatAct(
  client: HandlerContext['client'],
  params: ChatActParams,
  options?: {
    command?: string
    explainRefusal?: ChatAppCliRegistration['explainRefusal']
    timeoutMs?: number
  }
) {
  const noBotMessage = notBotSessionMessage(options?.command ?? params.source ?? 'slack')
  const answer = await client
    .call<ActResponse>('connector.act', params, { timeoutMs: options?.timeoutMs ?? ACT_TIMEOUT_MS })
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'not_a_bot_session') {
        throw new RuntimeClientError(error.code, noBotMessage)
      }
      throw error
    })
  if (!answer.result.ok) {
    const explained = options?.explainRefusal?.(params, answer.result)
    if (explained) {
      throw explained
    }
    throw new RuntimeClientError(answer.result.refusal, answer.result.message, answer.result.data)
  }
  return { ...answer, result: answer.result.result }
}

function formatAttachResult<ExtraVerb extends string>(
  reg: ChatAppCliRegistration<ExtraVerb>,
  result: ActionResult
): string {
  return reg.formatResult
    ? reg.formatResult('attach', result)
    : formatCoreActionResult('attach', result, { formatFindLine: reg.formatFindLine })
}

function oldAppDownloadError(command: string): RuntimeClientError {
  return new RuntimeClientError(
    'incompatible_runtime',
    `The running Orca app is too old for \`orca ${command} read --download\`; update Orca and try again.`
  )
}

/** Saves the file an answer points to, and prints the answer without the address and ticket it came by. */
async function saveDownloadAndPrint(
  app: { source: ChatAppSource; command: string },
  answer: Awaited<ReturnType<typeof callChatAct>>,
  download: NonNullable<ActionResult['download']>,
  {
    cwd,
    json,
    out,
    isLocal
  }: { cwd: string; json: boolean; out: string | undefined; isLocal: boolean }
): Promise<void> {
  const { data: _data, url: _url, ticket: _ticket, filePath: _path, ...file } = download
  const savedTo = await saveDownload(
    cwd,
    out,
    // Only an app this computer talks to itself may name a file on it.
    isLocal ? download : { ...download, filePath: undefined },
    undefined,
    { command: app.command, label: CHAT_APPS[app.source].label }
  )
  printResult({ ...answer, result: { ...answer.result, download: file, savedTo } }, json, () =>
    formatSaved(file, savedTo)
  )
}

function directUploadAttach<ExtraVerb extends string>(
  reg: ChatAppCliRegistration<ExtraVerb>
): CommandHandler {
  return async ({ flags, client, json, cwd }) => {
    const sessionId = botSessionIdFor(reg.command)
    const ref = getRequiredStringFlag(flags, 'ref')
    refuseWrongSource(reg.source, ref)
    const file = await localFile(cwd, getRequiredStringFlag(flags, 'file'))
    const text = await readMessageText(flags, cwd, false)
    const stageId = newPostId()
    const staged = await callChatAct(
      client,
      {
        sessionId,
        source: reg.source,
        verb: 'attach',
        ref,
        args: { ...uploadArgs(file), postId: stageId }
      },
      { command: reg.command, explainRefusal: reg.explainRefusal }
    )
    if (!staged.result.upload) {
      throw new RuntimeClientError(
        'cloud_lacks_direct_files',
        "Orca Cloud didn't say where to send the file; nothing was posted. Update Orca and try again."
      )
    }
    await uploadFile(staged.result.upload.url, file)
    const place = staged.result.target?.ref ?? ref
    const posted = await callChatAct(
      client,
      {
        sessionId,
        source: reg.source,
        verb: 'attach',
        ref: place,
        args: { files: [stageId], ...(text ? { text } : {}), postId: newPostId() }
      },
      { command: reg.command, explainRefusal: reg.explainRefusal }
    )
    printResult(posted, json, (value) => formatAttachResult(reg, value))
  }
}

function localFileAttach<ExtraVerb extends string>(
  reg: ChatAppCliRegistration<ExtraVerb>
): CommandHandler {
  return async ({ flags, client, json, cwd }) => {
    const sessionId = botSessionIdFor(reg.command)
    const ref = getRequiredStringFlag(flags, 'ref')
    refuseWrongSource(reg.source, ref)
    // The host opens the path itself, so another computer's file would go in its place.
    if (client.isRemote) {
      throw new RuntimeClientError(
        'invalid_environment',
        `Attaching ${CHAT_APPS[reg.source].label} files only works on the machine running the Orca host. Run the command there, with a file on that machine. Nothing sent.`
      )
    }
    const file = await localFile(cwd, getRequiredStringFlag(flags, 'file'))
    const text = await readMessageText(flags, cwd, false)
    const posted = await callChatAct(
      client,
      {
        sessionId,
        source: reg.source,
        verb: 'attach',
        ref,
        args: {
          filePath: file.path,
          upload: { name: file.name, size: file.size },
          ...(text ? { text } : {}),
          postId: newPostId()
        }
      },
      {
        command: reg.command,
        explainRefusal: reg.explainRefusal,
        timeoutMs: LOCAL_FILE_TIMEOUT_MS
      }
    )
    printResult(posted, json, (value) => formatAttachResult(reg, value))
  }
}

/** Creates command handlers for every core and native extra verb declared in a typed app registration. */
export function createChatAppHandlers<ExtraVerb extends string = never>(
  reg: ChatAppCliRegistration<ExtraVerb>
): Record<string, CommandHandler> {
  const handlers: Record<string, CommandHandler> = {}
  const makeHandler = (verb: CoreNonAttachVerb | ExtraVerb): CommandHandler => {
    const refFlag: 'ref' | 'query' = verb === 'find' ? 'query' : 'ref'
    return async ({ flags, client, json, cwd }) => {
      const sessionId = botSessionIdFor(reg.command)
      const ref = reg.refOf
        ? reg.refOf(verb, flags, refFlag)
        : getRequiredStringFlag(flags, refFlag)
      // find takes a name, and a channel may be called ENG-42.
      refuseWrongSource(reg.source, ref, { findsNames: verb === 'find' })
      refuseOutWithoutDownload(flags)
      const out = getPresentStringFlag(flags, 'out')
      const args = reg.actionArgs
        ? await reg.actionArgs(verb, flags, cwd)
        : isCoreNonAttachVerb(verb)
          ? await coreChatActionArgs(verb, flags, cwd)
          : {}
      const isLocal = isLocalChatAppSource(reg.source)
      if (args.download && isLocal && client.isRemote) {
        throw new RuntimeClientError(
          'invalid_environment',
          `Downloading ${CHAT_APPS[reg.source].label} files only works on the machine running the Orca host.`
        )
      }
      const answer = await callChatAct(
        client,
        { sessionId, source: reg.source, verb, ...(ref ? { ref } : {}), args },
        {
          command: reg.command,
          explainRefusal: (params, failure) =>
            reg.explainRefusal?.(params, failure) ??
            (isLocal &&
            params.verb === 'read' &&
            params.args.download &&
            failure.refusal === 'unsupported'
              ? oldAppDownloadError(reg.command)
              : null)
        }
      )
      const { result } = answer
      if (result.download) {
        await saveDownloadAndPrint(reg, answer, result.download, { cwd, json, out, isLocal })
        return
      }
      if (args.download) {
        throw isLocal
          ? oldAppDownloadError(reg.command)
          : new RuntimeClientError(
              'cloud_lacks_direct_files',
              "Orca Cloud didn't send the file; nothing was saved."
            )
      }
      const shown = result.matches
        ? { ...result, matches: result.matches.filter((match) => isRefOf(reg.source, match.ref)) }
        : result
      printResult({ ...answer, result: shown }, json, (value) =>
        reg.formatResult
          ? reg.formatResult(verb, value)
          : isCoreChatVerb(verb)
            ? formatCoreActionResult(verb, value, { formatFindLine: reg.formatFindLine })
            : value.target
              ? refViewLine(value.target)
              : 'Done.'
      )
    }
  }
  for (const verb of reg.verbs) {
    handlers[`${reg.command} ${verb}`] =
      verb === 'attach'
        ? (reg.attach ??
          (reg.attachMode === 'local-file' ? localFileAttach(reg) : directUploadAttach(reg)))
        : makeHandler(verb)
  }
  for (const verb of reg.extraVerbs ?? []) {
    handlers[`${reg.command} ${verb}`] = makeHandler(verb)
  }
  return handlers
}
