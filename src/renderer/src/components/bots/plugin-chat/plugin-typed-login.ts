import type { ConnectorPluginApp } from '#shared/connector-bot-plugin-contract'

/** A secret goes as it was typed, as spaces can belong to it. */
export const typedPluginLogin = (
  fields: ConnectorPluginApp['fields'],
  typed: Record<string, string>
): Record<string, string> =>
  Object.fromEntries(
    fields.map(({ key, secret }) => {
      const value = typed[key] ?? ''
      return [key, secret ? value : value.trim()]
    })
  )
