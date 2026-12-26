// Which computer a bot's agent isn't signed in on. A bot on Windows runs the Windows agent, so a
// sign-in made inside WSL doesn't count for it; naming the computer says where to sign in.
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { hasWslHostRuntimeEnvironment } from '@/runtime/hosts/runtime-environment-catalog-index'
import { selectBotComputerLabel } from './use-bot-host-label'

export function botSignInWhereText(
  input: {
    agent: string
    /** The bot's computer by name; null when it is this computer or its name isn't known. */
    hostLabel: string | null
    /** The bot runs on this computer: not a server, nor a paired web window's server. */
    onThisComputer: boolean
    /** This computer is Windows and has a WSL host the bot could have gone on instead. */
    windowsWithWslHost: boolean
  },
  t: Translate = translate
): string {
  const { agent, hostLabel } = input
  if (hostLabel) {
    return t('bots.firstScreen.notSignedInOnHost', '{{agent}} isn’t signed in on {{host}}.', {
      agent,
      host: hostLabel
    })
  }
  if (!input.onThisComputer) {
    return t(
      'bots.firstScreen.notSignedInOnBotComputer',
      '{{agent}} isn’t signed in on the computer running this bot.',
      { agent }
    )
  }
  return input.windowsWithWslHost
    ? t(
        'bots.firstScreen.notSignedInOnWindows',
        '{{agent}} isn’t signed in on Windows. Signed in inside WSL? Make the bot on your WSL host instead.',
        { agent }
      )
    : t('bots.firstScreen.notSignedInHere', '{{agent}} isn’t signed in on this computer.', {
        agent
      })
}

/** {@link botSignInWhereText} for a bot whose agent isn't signed in (`owed`); null otherwise. */
export function useBotSignInWhere(
  hostId: ExecutionHostId,
  agent: string,
  owed: boolean
): string | null {
  const t = useTranslate()
  const onThisComputer = hostId === LOCAL_EXECUTION_HOST_ID && !isPairedWebClientWindow()
  const wslApplies = owed && onThisComputer && isWindowsDesktopClient()
  // Why gated: setup screens stay mounted while this line can't show, and each selector reruns on
  // every store write; ungated, both read the host catalog for nothing.
  const hostLabel = useAppStore((s) => (owed ? selectBotComputerLabel(s, hostId) : null))
  const hasWslHost = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => wslApplies && hasWslHostRuntimeEnvironment(runtimeEnvironments)
  )
  if (!owed) {
    return null
  }
  return botSignInWhereText({ agent, hostLabel, onThisComputer, windowsWithWslHost: hasWslHost }, t)
}
