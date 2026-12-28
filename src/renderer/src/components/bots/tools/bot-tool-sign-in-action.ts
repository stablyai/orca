// A tool's sign-in as every surface shows it (the Connectors row, Settings › Tools, the chat's
// tool-added card): one status, one line and one action, whether Orca signs in or the agent's CLI.
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { BotRef } from '@/lib/bot-hosts'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import { connectorBrowserChoices, type ConnectorBrowser } from '@/lib/connector-page-browser-policy'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotAgent } from '../../../../../shared/bot-types'
import type { BotOwnTool, BotToolProblem } from '../../../../../shared/bot-tools'
import { botToolSignInFailureWords } from '../../../../../shared/bot-tool-sign-in'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  botToolSignInFace,
  type BotToolSignInFace
} from '../../../../../shared/bots/tools/bot-tool-sign-in-face'
import {
  botToolErrorMessage,
  botToolSignInFailure,
  useBotToolCliLoopbackRelayed,
  useBotToolHostSignIn,
  connectBotTool,
  openBotToolSignInPage,
  useBotToolSignIn
} from './bot-tools-client'
import { useNativeChatViewGuard } from '../../native-chat/pane/ownership/native-chat-view-memory'

/**
 * A sign-in face in words, one mapping for every surface: `line` for a row (Connectors, Settings ›
 * Tools, the chat card) and `need` for Needs you. Never signed in asks for a first sign-in; only a
 * lost one asks to sign in again. Null `need`: the face is not a sign-in to ask for.
 */
export function botToolSignInWords(
  face: BotToolSignInFace | null,
  t: Translate,
  name: string,
  /** The computer the bot runs on, for "Update Orca on …". */
  hostName: string | null = null
): { line: string | null; need: string | null } {
  switch (face) {
    case 'signed-in':
      return { line: t('bots.toolApp.signedIn', 'Signed in'), need: null }
    case 'needs-sign-in':
      return {
        line: t('bots.toolApp.needsSignIn', 'Needs sign-in'),
        need: t('bots.needs.signIn', '{{name}} needs you to sign in.', { name })
      }
    case 'sign-in-again':
      return {
        line: t('bots.toolApp.signInAgain', 'Sign in again'),
        need: t('bots.needs.signInAgain', '{{name}} needs you to sign in again.', { name })
      }
    case 'waiting':
      return { line: t('bots.toolApp.finishInBrowser', 'Finish in browser'), need: null }
    case 'finishing':
      return { line: t('bots.toolApp.finishing', 'Finishing sign-in…'), need: null }
    case 'update-needed':
      return { line: updateRowLine(t, hostName), need: null }
    case 'unreachable':
      return { line: t('bots.toolApp.cantReach', 'Can’t reach'), need: null }
    case 'unsupported':
      return { line: t('bots.apps.unsupported', 'This app isn’t supported yet'), need: null }
    case null:
      return { line: null, need: null }
  }
}

export type BotToolSignInAction = {
  face: BotToolSignInFace | null
  /** The status line; null with no face. */
  line: string | null
  /** The button that signs in, when one is due; it starts a new sign-in that replaces any waiting. */
  action: {
    label: string
    run: (destination?: ConnectorBrowser) => void
    busy: boolean
    choices?: readonly ConnectorBrowser[]
  } | null
  /** A sign-in from this window waits on the address its browser lands on, pasted back. */
  pasteBack: boolean
  /** A sign-in from this window is under way. */
  started: boolean
  /** Starts a sign-in whatever the face (a signed-in row's "Sign in again"). */
  signIn: () => void
}

/** Browser choices for a tool's Sign in action; undefined when the CLI opens the browser itself. */
export function botToolSignInBrowserChoices(
  hostId: ExecutionHostId,
  {
    owned,
    agent,
    windowsDesktop = isWindowsDesktopClient(),
    pairedWebClient = isPairedWebClientWindow()
  }: { owned: boolean; agent?: BotAgent; windowsDesktop?: boolean; pairedWebClient?: boolean }
): ConnectorBrowser[] | undefined {
  // On Windows, `claude mcp login` opens the system browser directly and returns no URL.
  if (!owned && hostId === LOCAL_EXECUTION_HOST_ID && windowsDesktop && agent !== 'codex') {
    return undefined
  }
  // The paired web client has no Orca browser and always signs in via the regular browser.
  if (owned && pairedWebClient) {
    return ['regular']
  }
  return connectorBrowserChoices('loopback', {
    hostId,
    pairedFallback: !pairedWebClient
  })
}

export function useBotToolSignInAction(
  bot: BotRef & { agent?: BotAgent },
  tool: BotOwnTool,
  problem: BotToolProblem | undefined,
  /** The list could not be read, so nothing is on its way to replace `tool`. */
  listFailed = false
): BotToolSignInAction {
  const t = useTranslate()
  const { active: started, outcome, failure, hostName } = useBotToolSignIn(bot, tool.name)
  // The kept list still shows the tool as it was during the sign-in, until a reread replaces it.
  const [signingIn, setSigningIn] = useState<BotOwnTool | null>(null)
  if (started && signingIn !== tool) {
    setSigningIn(tool)
  }
  const awaitsList = !listFailed && !started && outcome === 'done' && signingIn === tool
  // Kept with the chat tab when shown in a chat: a card released mid-connect returns still connecting.
  const [busy, setBusy] = useNativeChatViewGuard(`bot-tool-sign-in:${bot.id}:${tool.name}`, false)
  const host = useBotToolHostSignIn(bot, tool.name)
  const cliRelayed = useBotToolCliLoopbackRelayed(bot, tool.name)
  const hosted = started ? host : null
  const face = botToolSignInFace(
    tool,
    awaitsList ? undefined : problem,
    started || awaitsList,
    failure?.code,
    awaitsList || hosted?.state === 'finishing'
  )
  const owned = Boolean(tool.signIn)
  const run = (destination?: ConnectorBrowser): void => {
    setBusy(true)
    void connectBotTool(bot, tool.name, owned, destination)
      .then(() => {
        // The connect resolves with this failure, and the row alone would look untouched.
        const failed = botToolSignInFailure(bot, tool.name)
        if (failed?.code === 'no-keyring' || failed?.privateOrigin) {
          toast.error(botToolSignInFailureWords(failed, hostName ?? '', t))
        }
      })
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const hostedUrl = hosted?.paste ? hosted.url : null
  const regularUrl = hosted?.regularBrowser ? hosted.url : null
  const routedUrl = hosted && !hosted.regularBrowser ? hosted.url : null
  const openAgain = (destination?: ConnectorBrowser): void => {
    if (regularUrl && (!destination || destination === 'regular')) {
      openBotToolSignInPage(regularUrl)
      return
    }
    if (routedUrl && !destination) {
      openBotHostPageOrSay(bot.hostId, routedUrl, { bot, local: 'system' })
      return
    }
    run(destination)
  }
  const signIn = t('bots.toolApp.signIn', 'Sign in')
  const picksBrowser = face === 'needs-sign-in' || face === 'sign-in-again' || face === 'waiting'
  const actionLabel =
    face === 'needs-sign-in' || face === 'sign-in-again'
      ? signIn
      : face === 'waiting'
        ? t('bots.apps.openPageAgain', 'Open page again')
        : face === 'unreachable'
          ? t('bots.composio.tryAgain', 'Try again')
          : null
  const choices = picksBrowser
    ? botToolSignInBrowserChoices(bot.hostId, {
        owned,
        agent: bot.agent
      })
    : undefined
  const { line } = botToolSignInWords(face, t, tool.name, hostName)
  // On a single-browser paste row (web/phone), the page opens again beside its paste field; keep
  // the picker when the user can switch to another browser (e.g. paired Orca browser).
  const hideForPaste = face === 'waiting' && hostedUrl !== null && (choices?.length ?? 0) <= 1
  return {
    face,
    line,
    action:
      actionLabel && !hideForPaste
        ? {
            label: actionLabel,
            run: face === 'waiting' ? openAgain : run,
            busy,
            ...(choices ? { choices } : {})
          }
        : null,
    pasteBack:
      started &&
      (hosted
        ? hosted.paste && hosted.state === 'waiting'
        : !tool.signIn && !cliRelayed && problem?.kind === 'sign-in'),
    started,
    signIn: () => run()
  }
}

/** A row's short "Update Orca on <host>". */
function updateRowLine(t: Translate, host: string | null): string {
  return host
    ? t('bots.toolApp.updateHostShort', 'Update Orca on {{host}}', { host })
    : t('bots.toolApp.updateServerShort', 'Update Orca on the server')
}

/** "Update Orca on <host> to sign in to apps", for a host whose Orca can't sign in for this device. */
export function updateLine(t: Translate, host: string | null): string {
  return host
    ? t('bots.toolApp.updateHost', 'Update Orca on {{host}} to sign in to apps', { host })
    : t('bots.toolApp.updateServer', 'Update Orca on the server to sign in to apps')
}
