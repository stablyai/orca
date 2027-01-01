import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
// Signing a bot's own tool in: the agent's CLI names the page to open and waits on its own localhost
// callback, which a browser on another computer can't reach, so the address it ended on can be pasted back.
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { pastedReturnAddress } from '#shared/pasted-return-address'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotToolServer } from '#shared/bot-tools'
import { codexThread, codexToolProblems, isTakenByCodexStdio } from './bot-tools-codex'
import { redactBotToolText } from './bot-tool-redaction'
import { readBotToolServers } from './bot-tools-file'
import {
  codexSession,
  codexStdioToolNames,
  hasBotToolsCli,
  type BotToolsCli,
  type BotToolsHome
} from './bot-tools-host'
import { claudeSignInFolder } from './bot-tools-claude-sign-in-folder'
import { cliWithLaunchTools } from './bot-launch-tools'
import { advanceBotToolsEpoch } from './bot-tools-revision'

const LoginStarted = lazyZodSchema(() => z.object({ authorizationUrl: z.string() }))

// Time to finish signing in in the browser.
const SIGN_IN_TIMEOUT_MS = 600_000
const LINK_WAIT_MS = 30_000
const SIGN_IN_END_WAIT_MS = 3_000

type BotToolSignInStatus = 'pending' | 'done' | 'failed' | 'none'

type SignIn = {
  /** Where it waits for the browser, so a pasted address goes only there. */
  callback: string | null
  status: Exclude<BotToolSignInStatus, 'none'>
}

// The latest sign-in per bot and tool; its CLI reports the outcome, so watching it runs nothing.
const signIns = new Map<string, SignIn>()
const signInKey = (botId: string, name: string) => `${botId}\0${name}`

const BOT_TOOL_CALLBACK_FETCH_TIMEOUT_MS = 15_000
const LOOPBACK_CALLBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function isLoopbackCallbackUrl(url: URL): boolean {
  return (
    url.protocol === 'http:' &&
    LOOPBACK_CALLBACK_HOSTS.has(url.hostname) &&
    !url.username &&
    !url.password
  )
}

type Run = {
  key: string
  end: AbortController
  ended: Promise<unknown>
  stopped?: Promise<unknown>
}
/** Every sign-in whose CLI still runs, an earlier try of the same tool too. */
const running = new Set<Run>()

function callbackOf(authorizationUrl: string | null): string | null {
  if (!authorizationUrl) {
    return null
  }
  try {
    // Reject server-planted duplicate redirect_uri parameters and non-loopback callbacks.
    const uris = new URL(authorizationUrl).searchParams.getAll('redirect_uri')
    if (uris.length !== 1) {
      return null
    }
    const callbackUrl = new URL(uris[0]!)
    return isLoopbackCallbackUrl(callbackUrl) ? callbackUrl.href : null
  } catch {
    // A page with no callback of its own can't be finished by pasting.
    return null
  }
}

/** How the last sign-in this host started for the tool went; 'none' when it started none. */
export function botToolSignInStatus(botId: string, name: string): BotToolSignInStatus {
  return signIns.get(signInKey(botId, name))?.status ?? 'none'
}

/** Ends a removed tool's sign-in, or every one of a deleted bot's, so none is saved afterwards. */
export async function endBotToolSignIns(botId: string, name?: string): Promise<void> {
  const ends = (key: string) =>
    name === undefined ? key.startsWith(`${botId}\0`) : key === signInKey(botId, name)
  for (const key of signIns.keys()) {
    if (ends(key)) {
      signIns.delete(key)
    }
  }
  const stop = (run: Run) => {
    run.end.abort(new BotFailureError('toolSignInEnded'))
    // A slow CLI isn't killed harder: it may be writing the owner's own login file.
    return Promise.race([run.ended, delay(SIGN_IN_END_WAIT_MS, undefined, { ref: false })])
  }
  // One wait per run, shared by everyone who ends it.
  await Promise.all(
    [...running].filter(({ key }) => ends(key)).map((run) => (run.stopped ??= stop(run)))
  )
}

/** Claude on a Windows host opens its own browser there, so its sign-in asked from another computer
 *  (a paired device or a teammate's Orca) is refused rather than opened on the host's screen. */
function refuseHostBrowserSignIn(caller: RpcCallerIdentity | undefined): void {
  if (process.platform === 'win32' && caller?.kind === 'paired-device') {
    throw new Error('This tool signs in on the computer the agent runs on. Sign in to it there.')
  }
}

/**
 * Starts a tool's browser sign-in and answers with the page to open once the CLI names it; the CLI
 * keeps waiting for the browser on this host. Null: the CLI opened the browser itself.
 */
export async function connectBotTool(
  botId: string,
  name: string,
  resolveCli: () => Promise<BotToolsHome>,
  caller?: RpcCallerIdentity
): Promise<{ authorizationUrl: string | null }> {
  // Pending from the start, replacing any earlier try: the CLI can take seconds to name its page,
  // and a client waiting on this must not read an earlier try's outcome, or none, meanwhile.
  const signIn: SignIn = { callback: null, status: 'pending' }
  const key = signInKey(botId, name)
  signIns.set(key, signIn)
  const end = new AbortController()
  const started = resolveCli().then(async (cli) => ({
    folder: cli.folder,
    ...(await startLogin(cli, name, caller, end.signal))
  }))
  const ended = started.then((login) => login.finished).catch(() => false)
  const run: Run = { key, end, ended }
  running.add(run)
  void ended.finally(() => running.delete(run))
  started.catch(() => {
    signIn.status = 'failed'
  })
  const { authorizationUrl, finished, folder } = await started
  signIn.callback = callbackOf(authorizationUrl)
  void finished.then(
    (signedIn) => {
      signIn.status = signedIn ? 'done' : 'failed'
      if (signedIn) {
        // Open chats of this bot start again at their next turn to pick the sign-in up.
        advanceBotToolsEpoch(folder)
      }
    },
    () => {
      signIn.status = 'failed'
    }
  )
  return { authorizationUrl }
}

/**
 * Finishes a sign-in whose browser ran on another computer: the address it ended on names this
 * host's callback, which only this host can reach.
 */
export async function finishBotToolSignIn(
  cli: Pick<BotToolsHome, 'botId'>,
  name: string,
  address: string
): Promise<void> {
  const signIn = signIns.get(signInKey(cli.botId, name))
  const callback = signIn?.status === 'pending' ? signIn.callback : null
  let url: URL
  try {
    url = new URL(callback ? pastedReturnAddress(address, callback) : address.trim())
  } catch {
    throw new BotFailureError('toolSignInAddressIncomplete')
  }
  const expected = callback ? new URL(callback) : null
  if (
    !expected ||
    !isLoopbackCallbackUrl(expected) ||
    !isLoopbackCallbackUrl(url) ||
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    !url.searchParams.get('code')
  ) {
    throw new BotFailureError('toolSignInAddressWrong')
  }
  const answer = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(BOT_TOOL_CALLBACK_FETCH_TIMEOUT_MS)
  }).catch(() => null)
  await answer?.body?.cancel().catch(() => undefined)
  if (!answer || answer.status >= 400) {
    throw new BotFailureError('toolSignInEnded')
  }
}

async function startLogin(
  cli: BotToolsHome,
  name: string,
  caller: RpcCallerIdentity | undefined,
  signal: AbortSignal
): Promise<{ authorizationUrl: string | null; finished: Promise<boolean> }> {
  const servers = await readBotToolServers(cli.folder)
  const server = servers.find((entry) => entry.name === name)
  if (!server) {
    throw new BotFailureError('toolNotFound', { name })
  }
  if ('url' in server && server.credential) {
    throw new BotFailureError('toolNeedsNoSignIn', { name })
  }
  if (!hasBotToolsCli(cli)) {
    throw new BotFailureError('toolSignInAgentUnsupported', { name })
  }
  if (cli.agent === 'codex') {
    return codexLogin(cli, servers, server, signal)
  }
  refuseHostBrowserSignIn(caller)
  return claudeLogin(cli, servers, name, signal)
}

async function codexLogin(
  cli: BotToolsCli,
  servers: readonly BotToolServer[],
  server: BotToolServer,
  signal: AbortSignal
): Promise<{ authorizationUrl: string; finished: Promise<boolean> }> {
  const { name } = server
  const ownerStdioNames = await codexStdioToolNames(cli)
  // Its thread runs the owner's stdio server of that name instead, which has no sign-in.
  if (isTakenByCodexStdio(server, ownerStdioNames)) {
    throw new BotFailureError('toolNameTakenByCodexStdio', { name })
  }
  const link = Promise.withResolvers<string>()
  const launch = await cliWithLaunchTools(cli, servers)
  const login = codexSession(
    launch.cli,
    SIGN_IN_TIMEOUT_MS,
    async (rpc) => {
      const { threadId } = await codexThread(
        rpc,
        launch.cli,
        launch.tools,
        ownerStdioNames,
        (refused) => {
          if (refused === name) {
            throw new BotFailureError('toolNameTakenByCodexStdio', { name })
          }
        }
      )
      const started = await rpc.request('mcpServer/oauth/login', { name, threadId })
      const url = LoginStarted.safeParse(started).data?.authorizationUrl
      if (!url) {
        throw new BotFailureError('toolCodexNoSignInPage', { name })
      }
      link.resolve(url)
      // The session must stay up until the browser reaches its callback.
      return await waitUntil(SIGN_IN_TIMEOUT_MS, async () => {
        const answer = await rpc.request('mcpServerStatus/list', {
          threadId,
          serverName: name,
          detail: 'toolsAndAuthOnly'
        })
        return !codexToolProblems(answer, [name]).has(name)
      })
    },
    signal
  )
  login.catch((error: unknown) => link.reject(signal.aborted ? signal.reason : error))
  return { authorizationUrl: await link.promise, finished: login }
}

async function waitUntil(timeoutMs: number, done: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await done()) {
      return true
    }
    await delay(2_000)
  }
  return false
}

// Claude hands BROWSER the page; this writes it where Orca reads it and opens nothing.
const LINK_HELPER = `#!/bin/sh\nprintf '%s' "$1" > "$0.tmp" && mv "$0.tmp" "$0.link"\n`

/** `claude mcp login` needs a terminal; it waits on its own localhost callback until the browser returns. */
async function claudeLogin(
  cli: BotToolsCli,
  servers: readonly BotToolServer[],
  name: string,
  signal: AbortSignal
): Promise<{ authorizationUrl: string | null; finished: Promise<boolean> }> {
  const folder = await claudeSignInFolder(cli, servers)
  signal.throwIfAborted()
  // Windows has no sh for the helper, so Claude opens the browser there itself.
  const capture = process.platform !== 'win32'
  const dir = await mkdtemp(join(tmpdir(), 'orca-bot-tool-sign-in-'))
  const helper = join(dir, 'browser')
  if (capture) {
    await writeFile(helper, LINK_HELPER, { mode: 0o700 })
  }
  const { spawnUnifiedPty } = await import('../../pty/rust-pty-host/pty-backend')
  const child = await spawnUnifiedPty(cli.command, [...cli.prefixArgs, 'mcp', 'login', name], {
    cwd: folder,
    env: { ...cli.env, ...(capture ? { BROWSER: helper } : {}) },
    cols: 120,
    rows: 30
  })
  let output = ''
  child.onData((data) => {
    output = sliceTailAtCodeUnitLimit(`${output}${data}`, 4000)
  })
  const exited = new Promise<{ exitCode: number; signal?: number }>((resolve) =>
    child.onExit(resolve)
  )
  const timer = setTimeout(() => child.kill(), SIGN_IN_TIMEOUT_MS)
  signal.addEventListener('abort', () => child.kill(), { once: true })
  if (signal.aborted) {
    child.kill()
  }
  void exited.finally(() => {
    clearTimeout(timer)
    void rm(dir, { recursive: true, force: true })
  })
  // `claude mcp login` exits 0 once the browser has signed it in; one killed by a signal reports 0 too.
  const finished = exited.then((exit) => exit.exitCode === 0 && !exit.signal && !signal.aborted)
  if (!capture) {
    return { authorizationUrl: null, finished }
  }
  const deadline = Date.now() + LINK_WAIT_MS
  while (Date.now() < deadline) {
    const link = await readFile(`${helper}.link`, 'utf8').catch(() => null)
    if (link) {
      return { authorizationUrl: link.trim(), finished }
    }
    const exit = await Promise.race([exited, delay(250).then(() => null)])
    if (exit !== null) {
      const said = lastLine(redactBotToolText(output, servers))
      throw said === null
        ? new BotFailureError('toolClaudeSignInFailed', { name })
        : new Error(said)
    }
  }
  child.kill()
  throw new BotFailureError('toolClaudeNoSignInPage', { name })
}

// eslint-disable-next-line no-control-regex -- terminal output carries escape sequences.
const ESCAPES = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g

function lastLine(output: string): string | null {
  const lines = output
    .replace(ESCAPES, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.at(-1) ?? null
}
