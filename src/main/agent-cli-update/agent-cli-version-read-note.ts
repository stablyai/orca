import { AGENT_CLI_PRODUCT_NAMES } from '#shared/agent-launch/installation/agent-cli-product-names'
import type { AgentCliUpdateAgent } from '#shared/agent-launch/installation/agent-cli-update'
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'

// In this host's UI language, as its notifications are; a headless host sends the English.
export function agentCliVersionReadNote(
  agent: AgentCliUpdateAgent,
  location: string,
  version: string | null,
  latest: string | null
): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const product = AGENT_CLI_PRODUCT_NAMES[agent]
  if (!version) {
    return translate(
      'agentCliUpdate.unreadAfterUpdate',
      'Orca could not read the version of {{location}} after the update.',
      { location }
    )
  }
  return !latest
    ? translate(
        'agentCliUpdate.readsVersion',
        'Orca reads {{agent}} {{version}} from {{location}}.',
        { agent: product, version, location }
      )
    : translate(
        'agentCliUpdate.readsBehindLatest',
        'Orca reads {{agent}} {{version}} from {{location}}; the latest release is {{latest}}.',
        { agent: product, version, location, latest }
      )
}

export function agentCliUnwritableInstallNote(
  agent: AgentCliUpdateAgent,
  directory: string
): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return translate(
    'agentCliUpdate.unwritableInstall',
    "Orca can't update {{agent}}: it's installed in {{directory}}, which this account can't write to. Update it with the tool that installed it.",
    { agent: AGENT_CLI_PRODUCT_NAMES[agent], directory }
  )
}

export function agentCliUpdateUnverifiedNote(agent: AgentCliUpdateAgent): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return translate(
    'agentCliUpdate.verificationUnavailable',
    'Orca could not verify the installed version of {{agent}} against the latest release.',
    { agent: AGENT_CLI_PRODUCT_NAMES[agent] }
  )
}
