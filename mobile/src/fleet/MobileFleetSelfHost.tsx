import { useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import {
  fleetAgentActivityLabel,
  fleetAgentRows,
  fleetAgentStates,
  type FleetHostAgents
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-agents'
import {
  isFleetHostExpanded,
  setFleetHostExpanded
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-expanded-hosts'

/** A host as one row (name, version, agent counts, CPU/RAM) that opens to its overview; its agents,
 *  busy first, sit behind their own "Agents (n)" row. Both start collapsed and stay open while the
 *  app runs. */
export function MobileFleetSelfHost({
  expansionKey,
  title,
  subtitle,
  detail,
  lowDisk,
  agents,
  onOpenUsage,
  onOpenReclaim
}: {
  /** Names the host across coordinators, so its open state survives leaving the screen. */
  expansionKey: string
  title: string
  subtitle: string | undefined
  /** The host's bars under its line. */
  detail?: ReactNode
  lowDisk: ReactNode
  agents: FleetHostAgents | null
  onOpenUsage: (() => void) | null
  onOpenReclaim: (() => void) | null
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [open, setOpen] = useState(() => isFleetHostExpanded(expansionKey))
  const agentsKey = `${expansionKey}:agents`
  const [agentsOpen, setAgentsOpen] = useState(() => isFleetHostExpanded(agentsKey))
  const [showAllIdle, setShowAllIdle] = useState(false)
  const toggle = () => {
    setFleetHostExpanded(expansionKey, !open)
    setOpen(!open)
  }
  const toggleAgents = () => {
    setFleetHostExpanded(agentsKey, !agentsOpen)
    setAgentsOpen(!agentsOpen)
  }
  const rows = agents && agentsOpen ? fleetAgentRows(agents, showAllIdle) : null
  return (
    <ListGroup>
      <ListRow
        title={title}
        subtitle={subtitle}
        detail={detail}
        expanded={open}
        accessory={
          <View style={styles.accessory}>
            {lowDisk}
            <DisclosureChevron expanded={open} collapsedDeg={-90} expandedDeg={0}>
              <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
            </DisclosureChevron>
          </View>
        }
        onPress={toggle}
      />
      {open && onOpenUsage ? (
        <ListRow
          title={t('fleet.usage.title', 'Usage by workspace')}
          navigates
          onPress={onOpenUsage}
        />
      ) : null}
      {open && onOpenReclaim ? (
        <ListRow
          title={t('fleet.action.freeUpSpace', 'Free up space…')}
          accent
          onPress={onOpenReclaim}
        />
      ) : null}
      {open && agents && agents.agents.length > 0 ? (
        <ListRow
          title={t('fleet.agents.title', 'Agents ({{n}})', { n: agents.agents.length })}
          value={fleetAgentStates(t, agents)}
          expanded={agentsOpen}
          accessory={
            <DisclosureChevron expanded={agentsOpen} collapsedDeg={-90} expandedDeg={0}>
              <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
            </DisclosureChevron>
          }
          onPress={toggleAgents}
        />
      ) : null}
      {open && rows
        ? rows.shown.map((agent) => (
            <ListRow
              key={agent.key}
              title={agent.title}
              subtitle={[agent.agent, agent.workspace || null, agent.bot]
                .filter((part): part is string => part !== null)
                .join(' · ')}
              value={fleetAgentActivityLabel(t, agent.activity)}
              valueColor={
                agent.activity === 'working'
                  ? colors.statusGreen
                  : agent.activity === 'waiting'
                    ? colors.statusAmber
                    : colors.textSecondary
              }
            />
          ))
        : null}
      {open && rows && rows.hiddenIdle > 0 ? (
        <ListRow
          title={t('fleet.agents.showAllIdle', 'Show all {{n}} idle', {
            n: agents?.idle ?? 0
          })}
          accent
          onPress={() => setShowAllIdle(true)}
        />
      ) : null}
    </ListGroup>
  )
}

const styles = StyleSheet.create({
  accessory: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }
})
