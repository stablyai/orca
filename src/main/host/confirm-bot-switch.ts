import type { RuntimeDesktopHostPorts } from '../backend/runtime-desktop-host-ports'
import { translateMain } from '../i18n/main-i18n'
import { confirmPluginAction } from '../plugins/consent/plugin-action-confirmation'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { focusedWindow } from '../window/app-window-registry'

let asking = false
export const confirmBotSwitch: NonNullable<RuntimeDesktopHostPorts['confirmBotSwitch']> = async (
  request
) => {
  const focused = focusedWindow()
  const window = focused?.trust === 'full' ? focused.window : null
  if (asking || isBackgroundLaunch() || !window?.isFocused()) {
    return false
  }
  asking = true
  try {
    const timeout = AbortSignal.timeout(20_000)
    const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout
    const { bot, name, session, agent, model, effort, wholeBot } = request
    const result = await confirmPluginAction(
      window,
      {
        message: wholeBot
          ? translateMain(
              'bots.switch.cliAll',
              'Allow the local CLI to change this bot’s defaults and all chats, including groups?'
            )
          : translateMain(
              'bots.switch.cliChat',
              'Allow the local CLI to change the provider for this chat?'
            ),
        detail: JSON.stringify(
          { agent, model, effort, bot, name, ...(!wholeBot ? { session } : {}) },
          null,
          2
        ),
        confirmLabel: translateMain('bots.switch.cliAllow', 'Allow once')
      },
      signal
    )
    return result.answer === 'allowed' && !signal.aborted
  } finally {
    asking = false
  }
}
