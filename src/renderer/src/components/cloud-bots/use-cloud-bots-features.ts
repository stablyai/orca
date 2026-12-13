// The connector's advertised features (x-orca-cloud-bots-features), as main last saw them. A desktop
// newer than its connector shows a feature only once the connector says it serves it, so it never
// sends a field the connector's strict schema would refuse with a 400.
import { useEffect, useState } from 'react'

/** Policy environment.secretGrants: accepted, and kept across a PATCH that leaves it out (D5). */
export const SECRET_GRANTS_FEATURE = 'secret-grants'

/** Policy environment.mcpServerIds: the bot's team MCP servers, kept across a PATCH that leaves it out. */
export const MCP_SERVERS_FEATURE = 'mcp-servers'

/** Null until main answers, or before the connector has answered anything. */
export function useCloudBotsFeatures(): ReadonlySet<string> | null {
  const [features, setFeatures] = useState<ReadonlySet<string> | null>(null)
  useEffect(() => {
    let current = true
    void window.api?.cloudBots
      ?.features()
      .then((list) => {
        if (current && list) {
          setFeatures(new Set(list))
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])
  return features
}
