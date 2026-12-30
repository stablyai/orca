import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileManagedInstall } from './use-mobile-managed-install'

export type MobileAgentInstallAction = {
  kind: 'install' | 'website' | 'cancel'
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
  progress: { percent: number | null; detail: string } | null
  action: MobileAgentInstallAction | null
}

const megabytes = (bytes: number): string => (bytes / 1_000_000).toFixed(1)

function offer(agent: string, t: Translate): MobileAgentInstallCard {
  return {
    title: t('chat.install.title', 'Install {{agent}} to start chatting', { agent }),
    stripTitle: t('chat.install.continueTitle', 'Install {{agent}} to continue', { agent }),
    detail: null,
    stripDetail: null,
    hint: null,
    failed: false,
    working: false,
    progress: null,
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

/** For an agent Orca downloads itself; null once the host can run it. */
export function mobileManagedInstallCard(
  agent: string,
  state: MobileManagedInstall,
  t: Translate
): MobileAgentInstallCard | null {
  if (state.source !== null) {
    return null
  }
  const { operation } = state
  const running = operation && runningTitle(operation.phase, agent, t)
  if (operation && running) {
    const { downloadedBytes: done, totalBytes: total } = operation
    const cancel = t('common.cancel', 'Cancel')
    return {
      ...titled(agent, running, t),
      progress: {
        percent:
          operation.phase === 'downloading' && total ? Math.min(100, (done / total) * 100) : null,
        detail:
          operation.phase !== 'downloading'
            ? ''
            : total === null
              ? t('chat.install.downloaded', '{{done}} MB', { done: megabytes(done) })
              : t('chat.install.progressOf', '{{done}} of {{total}} MB', {
                  done: megabytes(done),
                  total: megabytes(total)
                })
      },
      action: { kind: 'cancel', label: cancel, short: cancel }
    }
  }
  if (operation?.kind === 'install' && operation.phase === 'failed') {
    const reason = operation.error ?? t('chat.install.failed', 'Installation failed. Try again.')
    return { ...failedCard(agent, t), detail: reason, stripDetail: reason }
  }
  if (!state.available) {
    return titled(
      agent,
      t('chat.install.unavailable', '{{agent}} is not available on this host.', { agent }),
      t
    )
  }
  const size = state.downloadBytes ? String(Math.ceil(state.downloadBytes / 1_000_000)) : null
  return {
    ...offer(agent, t),
    detail: size
      ? t(
          'chat.install.download',
          "One-time {{size}} MB download. It's shared by {{agent}} chats on the computer running this chat.",
          { size, agent }
        )
      : t(
          'chat.install.downloadNoSize',
          "One-time download. It's shared by {{agent}} chats on the computer running this chat.",
          { agent }
        ),
    stripDetail: size ? t('chat.install.downloadShort', '{{size}} MB download', { size }) : null
  }
}

function runningTitle(
  phase: NonNullable<MobileManagedInstall['operation']>['phase'],
  agent: string,
  t: Translate
): string | null {
  switch (phase) {
    case 'downloading':
      return t('chat.install.downloading', 'Downloading {{agent}}', { agent })
    case 'extracting':
      return t('chat.install.unpacking', 'Unpacking {{agent}}', { agent })
    case 'verifying':
      return t('chat.install.checking', 'Checking the download')
    default:
      return null
  }
}
