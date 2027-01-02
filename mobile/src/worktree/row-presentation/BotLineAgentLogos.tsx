import { View } from 'react-native'
import {
  BOT_WORKSPACE_LINE_LOGO,
  type BotWorkspaceLineAgent
} from '#shared/bots/sidebar/bot-sidebar-workspaces'
import { useMobileAgentHostScope } from '../../agents/mobile-agent-host-context'
import { formatMobileAgentTypeLabel } from '../../agents/mobile-tui-agents'
import { useMobileRegisteredAgentLabelsVersion } from '../../agents/use-mobile-tui-agent-label'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'

/** A bot worker line's agents by logo, one per kind, overlapping as on the desktop. */
export function BotLineAgentLogos({
  agent,
  ringColor
}: {
  agent: Pick<BotWorkspaceLineAgent, 'agentTypes'>
  /** The row's surface, which the gap between logos shows, as MobileBotFaceStack does. */
  ringColor?: string
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const hostScope = useMobileAgentHostScope()
  useMobileRegisteredAgentLabelsVersion(hostScope)
  const surface = ringColor ?? colors.bgBase
  const { size, step, gap } = BOT_WORKSPACE_LINE_LOGO
  return (
    <View
      style={{ width: (agent.agentTypes.length - 1) * step + size, height: size }}
      accessibilityLabel={agent.agentTypes
        .map((type) => formatMobileAgentTypeLabel(type, hostScope))
        .join(', ')}
    >
      {agent.agentTypes.map((type, index) => {
        // Later logos sit on earlier ones; a ring in the row's colour keeps them apart.
        const ring = index > 0 ? gap : 0
        return (
          <View
            key={type}
            style={[
              styles.logo,
              {
                left: index * step - ring,
                top: -ring,
                borderWidth: ring,
                borderColor: surface,
                backgroundColor: index > 0 ? surface : undefined,
                borderRadius: size / 2 + ring
              }
            ]}
          >
            <MobileAgentIcon agentId={type} size={size} />
          </View>
        )
      })}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  logo: { position: 'absolute' }
}))
