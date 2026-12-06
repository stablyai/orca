import { memo, useState } from 'react'
import type { AgentListRow } from '../agents/agent-list-rows'
import {
  AGENT_ROW_TEXT_INSET,
  AgentRowSeparator,
  MobileAgentListRows,
  type AgentListRowHandlers
} from '../agents/MobileAgentListRows'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { AutoHeight } from '../components/motion/AutoHeight'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { HostProfile } from '../host-catalog/host-profile'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

// Enough to act on without pushing Desktops off the first screen; the Agents tab has the rest.
const ACTIVE_ROWS_SHOWN = 3
// One per row Active may show: the room a row that hasn't arrived yet keeps.
const RESTING_SLOTS = ['first', 'second', 'third'] as const
/**
 * Room for one agent row: its three lines (title, one preview line, place) drawn empty in the row's own
 * type, so the room scales with the reader's text size as the row that fills it does. Hidden from
 * screen readers.
 */
function RestingRow() {
  return (
    <View
      className="px-4 py-3"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text variant="body"> </Text>
      <Text variant="subhead"> </Text>
      <Text variant="footnote"> </Text>
    </View>
  )
}

/**
 * Feed's short list of agents waiting on the user or working, those waiting first. Before a computer's
 * first read it keeps quiet room for the rows its stored counts expect, so Computers never move when
 * they land; a different count eases the section to size. Hidden when none are expected.
 */
export const MobileHomeActiveAgents = memo(function MobileHomeActiveAgents(props: {
  handlers: AgentListRowHandlers
  rows: readonly AgentListRow[]
  /** Rows still expected from computers that haven't read yet. */
  expected: number
  hosts: readonly HostProfile[]
  now: number
  /** No section sits above it. */
  first: boolean
  onSeeAll: () => void
}) {
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const shown = props.rows.slice(0, ACTIVE_ROWS_SHOWN)
  const slots = Math.min(ACTIVE_ROWS_SHOWN, props.rows.length + props.expected)
  // Rows that land in kept room fade in; rows Home already had at launch just draw.
  const [arriving] = useState(props.rows.length === 0 && slots > 0)
  // Feed's section wrapper fades the section in and glides its neighbours; this only eases its height.
  return (
    <AutoHeight>
      {slots > 0 ? (
        <>
          <MobileHomeSectionHeading
            title={t('home.activeAgents.heading', 'Active')}
            count={props.expected > 0 ? undefined : props.rows.length}
            aside={t('home.activeAgents.seeAll', 'See all agents')}
            onAsidePress={props.onSeeAll}
            first={props.first}
          />
          <View>
            {shown.length > 0 ? (
              <ArrivalFade animate={arriving && !reduceMotion}>
                <MobileAgentListRows
                  rows={shown}
                  footer="workspace"
                  nameDesktop={props.hosts.length > 1}
                  hosts={props.hosts}
                  now={props.now}
                  handlers={props.handlers}
                  staleStateEmpty
                />
              </ArrivalFade>
            ) : null}
            {RESTING_SLOTS.slice(shown.length, slots).map((slot) => (
              <View key={slot}>
                {slot !== RESTING_SLOTS[0] ? (
                  <AgentRowSeparator inset={AGENT_ROW_TEXT_INSET} />
                ) : null}
                <RestingRow />
              </View>
            ))}
          </View>
        </>
      ) : null}
    </AutoHeight>
  )
}, areStructurallyEqual)
