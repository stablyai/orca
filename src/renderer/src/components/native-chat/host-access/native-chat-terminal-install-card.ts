import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ManagedRuntimeInstallCard,
  ManagedRuntimeInstallLayout
} from '@/components/managed-runtime/managed-runtime-install-card'
import type { ManagedRuntimeInstallAction } from '@/components/managed-runtime/managed-runtime-install-view'
import type { AgentTerminalInstall } from './agent-terminal-install'

/** What the install view and its strip draw, whichever way the agent installs. */
export type NativeChatInstallCard = Omit<ManagedRuntimeInstallCard, 'action'> & {
  action: ManagedRuntimeInstallAction | { kind: 'website' | 'recheck'; label: string } | null
}

/** The managed install's card for an agent whose own installer runs in a terminal. */
export function nativeChatTerminalInstallCard(
  input: {
    agent: string
    layout: ManagedRuntimeInstallLayout
    phase: AgentTerminalInstall['phase'] | null
    /** The chat's computer has an install command; without one the maker's website opens. */
    installable: boolean
    paired: boolean
    /** The agent's Command in Settings is the person's own. */
    ownCommand: boolean
  },
  t: Translate = translate
): NativeChatInstallCard {
  const { agent, installable, paired, ownCommand, phase } = input
  const hero = input.layout === 'hero'
  const base = { detail: null, progress: null, steps: null, hint: null, action: null }
  if (phase === 'running') {
    return {
      ...base,
      tone: 'running',
      title: t('components.native-chat.terminalInstall.installing', 'Installing {{agent}}', {
        agent
      })
    }
  }
  const orCheckCommand = t(
    'components.native-chat.terminalInstall.orCheckCommand',
    'Or check its Command in Settings › Agents'
  )
  if (phase === 'failed') {
    return {
      ...base,
      tone: 'failed',
      title: t('components.managed-runtime.failedTitle', "Couldn't install {{agent}}", { agent }),
      detail:
        hero || paired
          ? null
          : t(
              'components.native-chat.terminalInstall.checkCommand',
              'Check its Command in Settings › Agents'
            ),
      hint: hero && !paired ? orCheckCommand : null,
      action: {
        kind: 'install',
        label: t('components.managed-runtime.tryAgain', 'Try again')
      }
    }
  }
  const detail = !installable
    ? t('components.native-chat.terminalInstall.website', "Opens {{agent}}'s website.", { agent })
    : paired
      ? t(
          'components.native-chat.terminalInstall.pairedTerminal',
          'Installs in a terminal on the computer running this chat.'
        )
      : hero || !ownCommand
        ? t('components.native-chat.terminalInstall.terminal', 'Installs in a terminal.')
        : t(
            'components.native-chat.terminalInstall.terminalOrCommand',
            'Installs in a terminal, or check its Command in Settings › Agents'
          )
  return {
    ...base,
    tone: 'offer',
    title: hero
      ? t('components.managed-runtime.installTitle', 'Install {{agent}} to start chatting', {
          agent
        })
      : t('components.managed-runtime.continueTitle', 'Install {{agent}} to continue', { agent }),
    // The strip's one line stands without a full stop.
    detail: hero ? detail : detail.replace(/[.。]$/, ''),
    // Settings opens on this computer, not on the one running a paired chat.
    hint:
      !hero || paired
        ? null
        : ownCommand
          ? orCheckCommand
          : t('components.managed-runtime.settingsHint', 'Also in Settings › Agents'),
    action:
      phase === 'siteOpened' && !installable
        ? {
            kind: 'recheck',
            label: t('components.native-chat.install.cliRecheck', 'Check again')
          }
        : {
            kind: installable ? 'install' : 'website',
            label: hero
              ? t('components.managed-runtime.install', 'Install {{agent}}', { agent })
              : t('components.managed-runtime.installShort', 'Install')
          }
  }
}
