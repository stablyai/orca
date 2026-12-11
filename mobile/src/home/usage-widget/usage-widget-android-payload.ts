import type { UsagePercentageDisplay } from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import { getProviderDisplayName } from '../../../../src/shared/agent-usage/display/usage-provider-windows'
import type { Translate } from '../../i18n/mobile-i18n'
import { formatCompactUnit } from '../../worktree/agent-lineage/agent-row-display'
import type { UsageWidgetSummary } from './usage-widget-summary'

/** Where the widget puts a number or a duration in a template; the widget formats times as they pass. */
export const ANDROID_USAGE_WIDGET_SLOT = '%s'
// Formatted through the real plural rules, then swapped for the slot; no catalog spells this number.
const UNIT_PROBE = 987_654

/** What OrcaUsageWidgetProvider renders, in the app's UI language: the widget can't run app code. */
export type AndroidUsageWidgetPayload = {
  version: 1
  display: UsagePercentageDisplay
  hosts: {
    id: string
    name: string
    online: boolean
    snapshotAt: number
    providers: {
      id: string
      title: string
      updatedAt: number
      windows: {
        kind: string
        label: string
        usedPercent: number
        /** Lets a 5h or 7d pick match pools of that length. */
        windowMinutes: number
        resetsAt: number | null
      }[]
    }[]
  }[]
  labels: ReturnType<typeof widgetLabels>
}

function unitTemplate(unit: 'minute' | 'hour' | 'day', t: Translate): string {
  return formatCompactUnit(UNIT_PROBE, unit, t).replace(
    String(UNIT_PROBE),
    ANDROID_USAGE_WIDGET_SLOT
  )
}

function widgetLabels(paired: boolean, t: Translate) {
  const slot = ANDROID_USAGE_WIDGET_SLOT
  const session = t('accounts.screen.sessionWindow', '5h')
  const weekly = t('accounts.screen.weeklyWindow', '7d')
  return {
    emptyTitle: t('home.usage.emptyTitle', 'No usage yet'),
    empty: paired
      ? t(
          'home.usage.addAccountsOnComputer',
          'Add accounts in Orca on your computer, in Settings → Accounts.'
        )
      : t('home.usage.pairComputer', 'Pair a computer to see agent account usage.'),
    offline: t('agents.sections.offline', 'Offline'),
    updatedJustNow: t('home.usage.updatedJustNow', 'Updated just now'),
    updatedAgo: t('home.usage.updatedAgo', 'Updated {{time}} ago', { time: slot }),
    resetsIn: t('home.usage.widgetResetsIn', 'Resets in {{duration}}', { duration: slot }),
    percentLeft: t('accounts.usage.percentLeft', '{{value}}% left', { value: slot }),
    minute: unitTemplate('minute', t),
    hour: unitTemplate('hour', t),
    day: unitTemplate('day', t),
    noAgentsTitle: t('home.usage.widgetNoAgentsTitle', 'No agents selected'),
    noAgents: t('home.usage.widgetNoAgents', 'Choose agents in this widget’s settings.'),
    showUsageFor: t('home.usage.showUsageFor', 'Show usage for'),
    automaticDesktop: t('home.usage.widgetAutomaticDesktop', 'Most recently updated'),
    agents: t('home.usage.widgetAgents', 'Agents'),
    agentsAutomatic: t('home.usage.widgetAgentsAutomatic', 'Automatic (most used)'),
    agentsChoose: t('home.usage.widgetAgentsChoose', 'Choose'),
    moveUp: t('home.usage.widgetMoveAgentUp', 'Move {{agent}} up', { agent: slot }),
    moveDown: t('home.usage.widgetMoveAgentDown', 'Move {{agent}} down', { agent: slot }),
    usageWindow: t('home.usage.widgetUsageWindow', 'Usage window'),
    windowBoth: t('home.usage.widgetWindowBoth', '{{session}} and {{weekly}}', { session, weekly }),
    limitAutomatic: t('home.usage.widgetLimitAutomatic', 'Highest usage'),
    session,
    weekly,
    layout: t('home.usage.widgetLayout', 'Layout'),
    layoutStandard: t('home.usage.widgetLayoutStandard', 'Standard'),
    layoutSingleBar: t('home.usage.widgetLayoutSingleBar', 'Single bar'),
    resetTime: t('home.usage.widgetResetTime', 'Reset time'),
    resetAuto: t('home.usage.widgetResetAuto', 'Auto'),
    resetShow: t('home.usage.widgetResetShow', 'Show'),
    resetHide: t('home.usage.widgetResetHide', 'Hide'),
    done: t('common.done', 'Done')
  }
}

/** The summary as the Android widget draws it; JSON-equal payloads need no write. */
export function buildAndroidUsageWidgetPayload(input: {
  summary: UsageWidgetSummary
  display: UsagePercentageDisplay
  /** Whether any desktop is paired, which picks the empty widget's hint. */
  paired: boolean
  t: Translate
}): AndroidUsageWidgetPayload {
  return {
    version: 1,
    display: input.display,
    hosts: input.summary.hosts.map((host) => ({
      id: host.id,
      name: host.name,
      online: host.online,
      snapshotAt: host.snapshotAt,
      providers: host.providers.map((provider) => ({
        id: provider.provider,
        title: getProviderDisplayName(provider.provider),
        updatedAt: provider.updatedAt,
        windows: provider.windows.map((window) => ({
          kind: window.kind,
          label: window.label,
          usedPercent: window.usedPercent,
          windowMinutes: window.windowMinutes,
          resetsAt: window.resetsAt
        }))
      }))
    })),
    labels: widgetLabels(input.paired, input.t)
  }
}
