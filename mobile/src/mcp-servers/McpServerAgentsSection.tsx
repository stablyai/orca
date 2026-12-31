import { Pressable, Text } from 'react-native'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { LoadingSpinner } from '../components/feedback/LoadingSpinner'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { pressedStyle } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { PhoneMcpServer, PhoneMcpServerList } from './mcp-server-operations'
import { McpStatusDot } from './mcp-server-row-parts'
import { mcpAgentName, type useMcpServerActions } from './use-mcp-server-actions'

/** A switch per installed agent, with Turn all on or off beside the title. */
export function McpServerAgentsSection({
  server,
  agents,
  agentsFailed,
  onRetry,
  agentProblems,
  locked,
  actions
}: {
  server: PhoneMcpServer
  agents: readonly string[]
  agentsFailed: boolean
  onRetry: (() => void) | null
  agentProblems: PhoneMcpServerList['agentProblems']
  locked: boolean
  actions: Pick<ReturnType<typeof useMcpServerActions>, 'agentOn' | 'setAgents'>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  if (agentsFailed) {
    return (
      <>
        <SectionHeader title={t('mcpServers.agents', 'Agents')} />
        <SettingsNote error>
          {t('mcpServers.agentsUnread', 'Couldn’t read the agents on this computer.')}
        </SettingsNote>
        <SettingsSection first>
          <ListRow
            title={t('common.retry', 'Retry')}
            accent
            busy={onRetry === null}
            accessory={
              onRetry === null ? (
                <LoadingSpinner size={16} color={colors.textSecondary} />
              ) : undefined
            }
            disabled={locked}
            onPress={() => onRetry?.()}
          />
        </SettingsSection>
      </>
    )
  }
  if (agents.length === 0) {
    return null
  }
  const off = agents.filter((agent) => !actions.agentOn(server, agent))
  const allOn = off.length === 0
  return (
    <>
      <SectionHeader
        title={t('mcpServers.agents', 'Agents')}
        trailing={
          agents.length > 1 ? (
            <Pressable
              onPress={() =>
                allOn
                  ? actions.setAgents(server, agents, false)
                  : actions.setAgents(server, off, true)
              }
              disabled={locked}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => pressed && pressedStyle}
            >
              <Text style={styles.turnAllOn}>
                {allOn
                  ? t('mcpServers.turnAllOff', 'Turn all off')
                  : t('mcpServers.turnAllOn', 'Turn all on')}
              </Text>
            </Pressable>
          ) : undefined
        }
      />
      <SettingsSection first>
        {agents.map((agent) => {
          const problem = agentProblems?.[agent]
          const on = actions.agentOn(server, agent)
          const name = mcpAgentName(agent)
          return (
            <ListRow
              key={agent}
              title={name}
              subtitle={
                problem?.kind === 'blocked' && agent === 'claude'
                  ? t('mcpServers.agentBlocked', 'Blocked by your organization’s Claude settings')
                  : problem?.detail
              }
              subtitleIcon={
                problem && problem.kind !== 'terminal-off' ? (
                  <McpStatusDot tone="amber" />
                ) : undefined
              }
              // Two lines at most, as the org-policy one takes.
              subtitleLines={2}
              leading={<MobileAgentIcon agentId={agent} size={18} />}
              accessory={
                <MobileSwitch
                  value={on}
                  disabled={locked}
                  accessibilityLabel={name}
                  onValueChange={(next) => actions.setAgents(server, [agent], next)}
                />
              }
            />
          )
        })}
      </SettingsSection>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  turnAllOn: { fontSize: 13, fontWeight: '600', color: colors.textPrimary }
}))
