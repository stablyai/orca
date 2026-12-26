import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  linkRouteDestinationLabel,
  type LinkRouteDestination
} from '@/store/plugins/installation/plugin-consent-copy'
import type { PluginContribution } from './plugin-contributions'

export function withMode(
  kindLabel: string,
  mode: 'light' | 'dark' | 'unknown' | undefined,
  t: Translate = translate
): string {
  if (mode === 'dark') {
    return `${kindLabel} · ${t('auto.components.settings.pluginContributions.dark', 'Dark')}`
  }
  if (mode === 'light') {
    return `${kindLabel} · ${t('auto.components.settings.pluginContributions.light', 'Light')}`
  }
  return kindLabel
}

/** "recipes/ubuntu-dev.json" → "Ubuntu dev"; manifests name these files by path only. */
export function nameFromContributionPath(path: string): string {
  const file = path.split('/').pop() ?? path
  const words = file
    .replace(/\.json$/i, '')
    .replace(/[-_.]+/g, ' ')
    .trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : path
}

/** Each item's text, or its id when it shows only an icon. */
export function statusBarItemTitles(
  items: readonly { id: string; text?: string }[] | undefined
): string[] {
  return (items ?? []).map((item) => item.text || item.id)
}

export function statusBarContributionRows(
  titles: readonly string[],
  t: Translate = translate
): PluginContribution[] {
  const detail = t('auto.components.settings.pluginContributions.statusBar', 'Status bar')
  return titles.map((title, index) => ({
    key: `statusBarItems:${index}`,
    kind: 'statusBarItems',
    title,
    detail,
    tone: 'default'
  }))
}

export function fontContributionRows(
  families: readonly string[],
  t: Translate = translate
): PluginContribution[] {
  const detail = t(
    'auto.components.settings.pluginContributions.font',
    'Font for the terminal, editor or interface'
  )
  return families.map((title, index) => ({
    key: `fonts:${index}`,
    kind: 'fonts',
    title,
    detail,
    tone: 'default'
  }))
}

/** Each server with its URL or the command line that starts it, so a review shows what runs. */
export function mcpServerContributionRows(
  servers: readonly { name: string; detail: string }[],
  t: Translate = translate
): PluginContribution[] {
  const label = t('auto.components.settings.PluginDetailSections.mcpServer', 'MCP server')
  return servers.map((server, index) => ({
    key: `mcpServers:${index}`,
    kind: 'mcpServers',
    title: server.name,
    detail: server.detail ? `${label} · ${server.detail}` : label,
    tone: 'default'
  }))
}

export function vmRecipeContributionRows(
  titles: readonly string[],
  t: Translate = translate
): PluginContribution[] {
  const detail = t('auto.components.settings.PluginDetailSections.recipe', 'Machine recipe')
  return titles.map((title, index) => ({
    key: `vmRecipes:${index}`,
    kind: 'vmRecipes',
    title,
    detail,
    tone: 'default'
  }))
}

export function chatAppContributionRows(
  names: readonly string[],
  t: Translate = translate
): PluginContribution[] {
  const detail = t('auto.components.settings.PluginDetailSections.chatApp', 'Chat app')
  return names.map((title, index) => ({
    key: `chatApps:${index}`,
    kind: 'chatApps',
    title,
    detail,
    tone: 'default'
  }))
}

export function linkRouteContributionRows(
  routes: readonly { hostname: string; destination?: LinkRouteDestination }[],
  t: Translate = translate
): PluginContribution[] {
  return routes.map((route) => ({
    key: `linkRoutes:${route.hostname}`,
    kind: 'linkRoutes',
    title: route.hostname,
    detail: route.destination
      ? linkRouteDestinationLabel(route.destination, t)
      : t('auto.components.settings.PluginLinkRouteConsentPreview.heading', 'Link destinations'),
    tone: 'default'
  }))
}
