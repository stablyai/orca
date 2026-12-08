import { Copy } from 'lucide-react-native'
import type { AgentCliUpdateAgent } from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import { AGENT_CLI_PRODUCT_NAMES } from '../../../../../src/shared/agent-launch/installation/agent-cli-product-names'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Button } from '../../../ui/components/Button'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { MotionSurface, Pressable, ScrollView, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

export type HostAgentCliUpdateFailure = {
  agent: AgentCliUpdateAgent
  output: string
  command?: string
  /** False when the computer can't run this update itself. */
  retryable: boolean
}

/** What an agent CLI update ran on the computer and what it printed, with one way forward. */
export function HostAgentCliUpdateFailureSheet(props: {
  failure: HostAgentCliUpdateFailure | null
  hostName: string
  online: boolean
  onClose: () => void
  onCopy: (command: string) => void
  onTryAgain: (agent: AgentCliUpdateAgent) => void
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const { failure } = props
  return (
    <BottomDrawer visible={failure !== null} onClose={props.onClose}>
      {failure ? (
        <View>
          <SheetHeader
            title={t('host.updates.cliFailedTitle', '{{product}} update failed', {
              product: AGENT_CLI_PRODUCT_NAMES[failure.agent]
            })}
            subtitle={props.hostName}
            leading={{ label: t('common.close', 'Close'), onPress: props.onClose }}
          />
          {failure.command ? (
            <View className="overflow-hidden rounded-lg bg-card">
              <Pressable
                onPress={() => props.onCopy(failure.command ?? '')}
                accessibilityRole="button"
                accessibilityLabel={t('host.updates.copyCommand', 'Copy {{command}}', {
                  command: failure.command
                })}
              >
                {({ pressed }) => (
                  <MotionSurface
                    className="min-h-11 flex-row items-center gap-3 px-4 py-3"
                    style={pressFillStyle(pressed, colors.fillPressed)}
                  >
                    <Text variant="mono" className="flex-1">
                      {failure.command}
                    </Text>
                    <Icon icon={Copy} size={20} color={colors.mutedForeground} />
                  </MotionSurface>
                )}
              </Pressable>
            </View>
          ) : null}
          <ScrollView
            className="mt-3 max-h-[260px] rounded-lg bg-card"
            contentContainerClassName="p-4"
          >
            <Text variant="mono" tone="muted" selectable>
              {failure.output.trim() ||
                t('host.updates.printedNothing', 'The command printed nothing.')}
            </Text>
          </ScrollView>
          <Text variant="footnote" tone="muted" className="mt-3 px-4">
            {t(
              'host.updates.cliFailedHelp',
              'Run it yourself on the computer, or fix what it printed and try again.'
            )}
          </Text>
          {failure.retryable ? (
            <View className="mt-4">
              <Button
                size="lg"
                label={t('host.updates.tryAgain', 'Try again')}
                disabled={!props.online}
                onPress={() => props.onTryAgain(failure.agent)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </BottomDrawer>
  )
}
