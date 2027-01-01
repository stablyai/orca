import type { Translate } from '../../../i18n/mobile-i18n'

export type MobileAgentInstallAction = {
  kind: 'install' | 'website'
  label: string
  /** The strip's shorter label. */
  short: string
}

/** What a missing agent's view says; the strip above the message box takes the short words. */
export type MobileAgentInstallCard = {
  title: string
  stripTitle: string
  detail: string | null
  stripDetail: string | null
  hint: string | null
  failed: boolean
  working: boolean
  action: MobileAgentInstallAction | null
}

function offer(agent: string, t: Translate): MobileAgentInstallCard {
  return {
    title: t('chat.install.title', 'Install {{agent}} to start chatting', { agent }),
    stripTitle: t('chat.install.continueTitle', 'Install {{agent}} to continue', { agent }),
    detail: null,
    stripDetail: null,
    hint: null,
    failed: false,
    working: false,
    action: installAction('install', agent, t)
  }
}

function installAction(
  kind: 'install' | 'website',
  agent: string,
  t: Translate
): MobileAgentInstallAction {
  return {
    kind,
    label: t('chat.install.install', 'Install {{agent}}', { agent }),
    short: t('chat.install.installShort', 'Install')
  }
}

function titled(agent: string, title: string, t: Translate): MobileAgentInstallCard {
  return { ...offer(agent, t), title, stripTitle: title, action: null }
}

function failedCard(agent: string, t: Translate): MobileAgentInstallCard {
  const retry = t('chat.install.tryAgain', 'Try again')
  return {
    ...titled(agent, t('chat.install.failedTitle', "Couldn't install {{agent}}", { agent }), t),
    failed: true,
    action: { kind: 'install', label: retry, short: retry }
  }
}

/** For an agent whose own installer runs in a terminal on the chat's computer. */
export function mobileTerminalInstallCard(
  agent: string,
  phase: 'running' | 'failed' | null,
  installable: boolean,
  t: Translate
): MobileAgentInstallCard {
  if (phase === 'running') {
    return {
      ...titled(agent, t('chat.install.installing', 'Installing {{agent}}', { agent }), t),
      working: true
    }
  }
  if (phase === 'failed') {
    return {
      ...failedCard(agent, t),
      stripDetail: t('chat.install.checkCommand', 'Check its Command in Settings › Agents'),
      hint: t('chat.install.orCheckCommand', 'Or check its Command in Settings › Agents')
    }
  }
  if (!installable) {
    const website = t('chat.install.website', "Opens {{agent}}'s website.", { agent })
    return {
      ...offer(agent, t),
      detail: website,
      stripDetail: website,
      action: installAction('website', agent, t)
    }
  }
  return {
    ...offer(agent, t),
    detail: t(
      'chat.install.pairedTerminal',
      'Installs in a terminal on the computer running this chat.'
    ),
    stripDetail: t('chat.install.terminalShort', 'Installs in a terminal')
  }
}
