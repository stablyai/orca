import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function formatTerminalSessionCount(count: number | null, t: Translate = translate): string {
  if (count === null) {
    return t('resourceManager.countUnavailable', 'terminal count unavailable')
  }
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.terminalSessionCount',
    '{{count}} terminal sessions',
    { count, defaultValue_one: '{{count}} terminal session' }
  )
}

/** Labelled "Orca", like the Resources panel row it always equals. */
function orcaMemoryText(memory: string, t: Translate): string {
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.orcaMemory',
    'Orca: {{memory}}',
    {
      memory
    }
  )
}

/** Shown while the figure is turned on but has no reading under 10 minutes old. */
function orcaMemoryUnavailableText(t: Translate): string {
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.orcaMemoryUnavailable',
    'Open Resources to read Orca memory'
  )
}

function spaceScanReadyLabel(t: Translate = translate): string {
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.spaceScanReady',
    'Space scan ready'
  )
}

/** Use stable role IDs for React keys and emphasis flags instead of locale-dependent text matching. */
export type ResourceManagerTooltipLine = {
  id: 'summary' | 'orca-memory' | 'space-scan' | 'sessions-hint'
  text: string
  emphasized: boolean
}

export function getResourceManagerTooltipLines(
  args: {
    sessionCount: number | null
    spaceScanReady: boolean
    orcaMemoryLabel: string | null
    /** The setting is on in a desktop window; off or on the web client, no line at all. */
    orcaMemoryShown: boolean
  },
  t: Translate = translate
): ResourceManagerTooltipLine[] {
  // Why: only Orca's own figure shows while closed; the per-owner sweep runs only while Resources is open.
  const lines: ResourceManagerTooltipLine[] = [
    {
      id: 'summary',
      text: t(
        'auto.components.status.bar.resource.manager.terminal.copy.ariaLabel',
        'Resource Manager, {{sessions}}',
        { sessions: formatTerminalSessionCount(args.sessionCount, t) }
      ),
      emphasized: false
    }
  ]

  if (args.orcaMemoryShown) {
    lines.push({
      id: 'orca-memory',
      text:
        args.orcaMemoryLabel === null
          ? orcaMemoryUnavailableText(t)
          : orcaMemoryText(args.orcaMemoryLabel, t),
      emphasized: false
    })
  }

  if (args.spaceScanReady) {
    lines.push({ id: 'space-scan', text: spaceScanReadyLabel(t), emphasized: true })
  }

  lines.push({
    id: 'sessions-hint',
    text:
      args.sessionCount === null
        ? t('resourceManager.openToObserve', 'Open Resources to observe terminal sessions.')
        : args.sessionCount !== null && args.sessionCount > 0
          ? t(
              'auto.components.status.bar.resource.manager.terminal.copy.sessionsGroupedByWorkspace',
              'Terminal sessions are grouped by workspace.'
            )
          : t(
              'auto.components.status.bar.resource.manager.terminal.copy.noTerminalSessions',
              'No terminal sessions yet.'
            ),
    emphasized: false
  })

  return lines
}

export function getResourceManagerAriaLabel(
  args: {
    sessionCount: number | null
    spaceScanReady: boolean
    orcaMemoryLabel: string | null
  },
  t: Translate = translate
): string {
  const sessionCount = formatTerminalSessionCount(args.sessionCount, t)
  const sessions =
    args.orcaMemoryLabel === null
      ? sessionCount
      : t(
          'auto.components.status.bar.resource.manager.terminal.copy.orcaMemoryAndSessions',
          'Orca memory {{memory}}, {{sessions}}',
          { memory: args.orcaMemoryLabel, sessions: sessionCount }
        )

  if (args.spaceScanReady) {
    return t(
      'auto.components.status.bar.resource.manager.terminal.copy.ariaLabelWithSpaceScan',
      'Resource Manager, {{sessions}}, {{spaceScan}}',
      { sessions, spaceScan: spaceScanReadyLabel(t) }
    )
  }

  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.ariaLabel',
    'Resource Manager, {{sessions}}',
    { sessions }
  )
}
