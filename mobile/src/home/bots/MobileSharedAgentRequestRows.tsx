// The shares offered to each paired computer's account, at the top of the Bots tab: each is the agent's
// row, dimmed, with an invite mark, and opens a sheet that explains it with Accept and Decline. The phone
// answers through that computer; accepted, the agent's own row takes its place once the computer pairs it.
import { useEffect, useMemo, useState } from 'react'
import { Alert, StyleSheet } from 'react-native'
import { Eye, Laptop, Mail, Moon, UserRound, Users, type LucideIcon } from 'lucide-react-native'
import type { SharedBotPhoneRequest } from '../../../../src/shared/bots/bot-share-phone'
import type { AgentCardService } from '../../../../src/shared/bots/agent-card-contract'
import { agentCardAvatar, agentCardServices } from '../../../../src/shared/bots/shared-agent-card'
import { aroundOwner, ownerShortName } from '../../../../src/shared/bots/shared-bot-owner-name'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { MobileConnectorSourceIcon, MobileGoogleMark } from '../../bots/MobileConnectorSourceIcon'
import { phoneSharedAgents } from '../../bots/shared-agents/phone-shared-agents'
import { watchPhoneSharedAgents } from '../../bots/shared-agents/phone-shared-agent-watch'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { ICON_STROKE, Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { HomeRowSeparator } from '../home-row'

type HostRequest = { pairedHostId: string; request: SharedBotPhoneRequest }

/** Every paired computer's requests, followed as their lists change. */
export function useSharedAgentRequests(hostIds: readonly string[]): readonly HostRequest[] {
  const [byHost, setByHost] = useState<ReadonlyMap<string, readonly SharedBotPhoneRequest[]>>(
    new Map()
  )
  const key = hostIds.join('\n')
  useEffect(() => {
    const agents = phoneSharedAgents()
    const stops = key
      .split('\n')
      .filter(Boolean)
      .map((hostId) =>
        watchPhoneSharedAgents(
          agents,
          () => agents.requests(hostId),
          (next) => setByHost((shown) => new Map(shown).set(hostId, next))
        )
      )
    return () => stops.forEach((stop) => stop())
  }, [key])
  // A computer unpaired since keeps no rows: its requests could no longer be answered.
  return useMemo(() => {
    const paired = new Set(key.split('\n'))
    return [...byHost]
      .filter(([pairedHostId]) => paired.has(pairedHostId))
      .flatMap(([pairedHostId, requests]) => requests.map((request) => ({ pairedHostId, request })))
  }, [byHost, key])
}

const FACT_ICONS: readonly LucideIcon[] = [Laptop, Eye, Moon]

/** What accepting means, in the desktop invite dialog's plain lines. */
function inviteFacts(
  t: ReturnType<typeof useMobileTranslation>,
  owner: string,
  agent: string
): string[] {
  return [
    t(
      'bots.share.invite.ownWorkspace',
      'You get your own chats, terminals and browser tabs on {{owner}}’s computer, using {{owner}}’s accounts.',
      { owner }
    ),
    t('bots.share.invite.everyoneSeesChats', 'Everyone with access sees all of {{name}}’s chats.', {
      name: agent
    }),
    t('bots.share.invite.pausesThere', 'It pauses while that computer is off.')
  ]
}

function requestAvatar(request: SharedBotPhoneRequest) {
  return mobileBotAvatarSource({ name: request.botName, ...agentCardAvatar(request.agentCard) })
}

function InviteSheetContent({
  request,
  onAnswer,
  onClose
}: {
  request: SharedBotPhoneRequest
  onAnswer: (accept: boolean) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const owner = ownerShortName(request.ownerName)
  const services = agentCardServices(request.agentCard)
  const facts = inviteFacts(t, owner, request.botName)
  return (
    <ConfirmContent
      media={<MobileBotAvatar avatar={requestAvatar(request)} size={56} />}
      title={request.botName}
      message={t('bots.share.invite.sharedWithYou', '{{owner}} shared it with you', {
        owner: request.ownerName
      })}
      details={
        <>
          {request.botPurpose ? (
            <Text
              variant="subhead"
              tone="muted"
              numberOfLines={4}
              className="mt-2 mb-3 text-center"
            >
              {request.botPurpose}
            </Text>
          ) : null}
          <View className="overflow-hidden rounded-lg bg-card">
            {facts.map((fact, index) => (
              <View key={fact} className="flex-row items-center gap-3 px-4 py-3">
                <Icon icon={FACT_ICONS[index] ?? Laptop} size={20} color={colors.mutedForeground} />
                <Text className="min-w-0 flex-1">{fact}</Text>
                {index < facts.length - 1 ? <HomeRowSeparator inset={48} /> : null}
              </View>
            ))}
          </View>
          {services.length > 0 ? (
            <View className="mt-3 flex-row flex-wrap items-center gap-2 px-1">
              <Text variant="footnote" tone="muted">
                {t('bots.share.invite.uses', 'Uses')}
              </Text>
              {services.map((service) => (
                <View
                  key={service}
                  className="h-6 flex-row items-center gap-1 rounded-sm bg-fill px-2"
                >
                  {service === 'google' ? (
                    <MobileGoogleMark size={12} />
                  ) : (
                    <MobileConnectorSourceIcon source={service} size={12} />
                  )}
                  <Text variant="caption" weight="medium">
                    {SERVICE_NAMES[service]}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </>
      }
      cancelLabel={t('bots.share.decline', 'Decline')}
      onCancelPress={() => onAnswer(false)}
      confirmLabel={t('bots.share.accept', 'Accept')}
      onConfirm={() => onAnswer(true)}
      onCancel={onClose}
    />
  )
}

const SERVICE_NAMES: Record<AgentCardService, string> = {
  github: 'GitHub',
  slack: 'Slack',
  linear: 'Linear',
  google: 'Google'
}

function RequestRow({ pairedHostId, request, divider }: HostRequest & { divider: boolean }) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const [open, setOpen] = useState(false)
  const [answering, setAnswering] = useState(false)
  const answer = async (accept: boolean): Promise<void> => {
    setOpen(false)
    setAnswering(true)
    const done = await phoneSharedAgents().answerRequest(pairedHostId, request.shareId, accept)
    if (!done) {
      setAnswering(false)
      Alert.alert(t('bots.share.requestFailed', 'Couldn’t answer the request. Try again.'))
    }
  }
  const invitedLine = (owner: string): string =>
    t('bots.share.invite.invitedYou', '{{owner}} invited you', { owner })
  const invited = invitedLine(request.ownerName)
  // The name shortens first, so who invited and "invited you" both stay readable.
  const { before, after } = aroundOwner(invitedLine)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${request.botName}, ${invited}`}
        disabled={answering}
        onPress={() => setOpen(true)}
      >
        {({ pressed }) => (
          <MotionSurface
            className="min-h-11 flex-row items-center gap-3 px-4 py-3"
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            {divider ? (
              <View
                pointerEvents="none"
                className="absolute top-0 right-0 left-[68px] bg-separator"
                style={{ height: StyleSheet.hairlineWidth }}
              />
            ) : null}
            <View>
              <View className="opacity-60">
                <MobileBotAvatar avatar={requestAvatar(request)} size={40} />
              </View>
              <View className="absolute -right-1 -bottom-1 size-5 items-center justify-center rounded-full bg-background">
                <Icon icon={Mail} size={16} color={colors.foreground} />
              </View>
            </View>
            <View className="min-w-0 flex-1">
              <View className="flex-row items-center gap-1 opacity-60">
                <Text variant="headline" tone="muted" numberOfLines={1} className="shrink">
                  {request.botName}
                </Text>
                <Users
                  strokeWidth={ICON_STROKE}
                  size={16}
                  color={colors.mutedForeground}
                  accessibilityLabel={t('bots.share.sharedBy', 'Shared by {{name}}', {
                    name: request.ownerName
                  })}
                />
              </View>
              <View className="flex-row items-center gap-1">
                <View className="size-5 items-center justify-center rounded-full bg-fill">
                  <UserRound strokeWidth={ICON_STROKE} size={16} color={colors.mutedForeground} />
                </View>
                <View className="min-w-0 shrink flex-row">
                  {before ? (
                    <Text variant="subhead" tone="muted" className="shrink-0">
                      {before}
                    </Text>
                  ) : null}
                  <Text variant="subhead" tone="muted" numberOfLines={1} className="shrink">
                    {request.ownerName}
                  </Text>
                  {after ? (
                    <Text variant="subhead" tone="muted" className="shrink-0">
                      {after}
                    </Text>
                  ) : null}
                </View>
              </View>
            </View>
            {answering ? (
              <Spinner />
            ) : (
              <Text variant="footnote" weight="semibold">
                {t('bots.share.invite.view', 'View invite')}
              </Text>
            )}
          </MotionSurface>
        )}
      </Pressable>
      <BottomDrawer visible={open} onClose={() => setOpen(false)}>
        <InviteSheetContent
          request={request}
          onAnswer={(accept) => void answer(accept)}
          onClose={() => setOpen(false)}
        />
      </BottomDrawer>
    </>
  )
}

/** The requests first in the Bots tab; nothing when there are none. */
export function MobileSharedAgentRequestRows({ requests }: { requests: readonly HostRequest[] }) {
  return requests.map(({ pairedHostId, request }, index) => (
    <RequestRow
      key={`${pairedHostId}:${request.shareId}`}
      pairedHostId={pairedHostId}
      request={request}
      divider={index > 0}
    />
  ))
}
