import { botFailureMessage, botFailureOutdatedPeer } from './bot-failure-message'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useState, type ReactNode } from 'react'
import { Check, Users } from 'lucide-react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { LIST_FACE_INSET, LIST_FACE_SLOT, ListGroup, ListRow } from '../components/list/ListGroup'
import { TextField } from '../components/composer-input/TextField'
import { MobileBotAvatar } from './MobileBotAvatar'
import { MobileBotFaceStack } from './MobileBotFaceStack'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { PhoneBot } from './host-bots-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import { groupCreate, groupUpdate } from './bot-group-operations'
import { useBotPurposes } from './use-bot-purposes'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupMissing,
  botGroupNameSuggestion,
  botGroupPickOrder,
  botGroupUnchanged
} from '../../../src/shared/bots/bot-group-pick'
import { sliceAtCodeUnitLimit } from '../../../src/shared/text/surrogate-safe-text-slice'
import { ListRow as PaperListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { Pressable, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'

/** New group and Edit group in one sheet: a live picture, the name, then the bots to pick. */
export function MobileBotGroupMembers({
  group,
  bots,
  client,
  hostName,
  onClose,
  onSaved
}: {
  group?: BotGroup
  bots: readonly PhoneBot[]
  client: RpcClient
  /** The computer the group runs on, which its own bots are on. */
  hostName: string
  onClose: () => void
  onSaved: (group: BotGroup) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // In pick order: the picture and the suggested name follow it.
  const [selected, setSelected] = useState<string[]>(
    () => group?.members.map((member) => member.botId) ?? []
  )
  const [name, setName] = useState(group?.name ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outdatedPeer, setOutdatedPeer] = useState<string | null>(null)
  const purposes = useBotPurposes(client)
  const savedIds = group?.members.map((member) => member.botId) ?? []
  const picked = botGroupPickOrder(savedIds, selected).flatMap(
    (id) => bots.find((bot) => bot.id === id) ?? []
  )
  // Bots on paired computers: the phone keeps them as they are, since a save without them keeps them.
  // They carry no `id`, so an uploaded picture, which is on that computer, shows as letters.
  const remote = group?.remoteMembers ?? []
  const suggestion = name
    ? null
    : suggestName(
        [...picked, ...remote].map((bot) => bot.name),
        t
      )
  const missingKey = botGroupMissing(picked.length + remote.length, name, group !== undefined)
  const missing =
    remote.length > 0 && picked.length === 0
      ? t('bots.groups.needsLocalBot', 'This group needs at least one bot on this computer.')
      : missingKey === 'pickTwo'
        ? t('bots.groups.pickTwo', 'Pick 2 or more bots')
        : missingKey === 'pickOne'
          ? t('bots.groups.pickOne', 'Pick a bot')
          : missingKey === 'nameIt'
            ? t('bots.groups.nameIt', 'Name the group')
            : null
  const unchanged =
    group !== undefined &&
    botGroupUnchanged(
      { name: group.name, botIds: savedIds },
      name,
      picked.map((bot) => bot.id)
    )
  const defaultId = group?.replyMode.kind === 'bot' ? group.replyMode.botId : null
  const toggle = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
    )
  }
  const save = async () => {
    if (busy || missing || unchanged) {
      return
    }
    setBusy(true)
    const botIds = picked.map((bot) => bot.id)
    try {
      const result = group
        ? groupUpdate.interpret(
            await groupUpdate.request(client, {
              groupId: group.id,
              revision: group.revision,
              name: name.trim(),
              botIds
            })
          )
        : groupCreate.interpret(await groupCreate.request(client, { name: name.trim(), botIds }))
      onSaved(result.group)
    } catch (error) {
      setError(botFailureMessage(error) ?? String(error))
      setOutdatedPeer(botFailureOutdatedPeer(error))
      setBusy(false)
    }
  }
  return (
    <BottomDrawer
      visible
      onClose={() => {
        if (!busy) {
          onClose()
        }
      }}
    >
      <SheetHeader
        title={
          group
            ? t('bots.groups.manageMembers', 'Manage members')
            : t('bots.groups.newGroup', 'New group')
        }
        leading={{
          label: t('bots.groups.cancel', 'Cancel'),
          onPress: onClose,
          disabled: busy
        }}
        trailing={{
          label: group ? t('bots.groups.save', 'Save') : t('bots.groups.create', 'Create'),
          onPress: () => void save(),
          disabled: missing !== null || unchanged,
          busy
        }}
      />
      <View className="items-center pt-3">
        {/* Mounted while empty too, so the first face picked pops in like the rest. */}
        <MobileBotFaceStack
          slot={96}
          ringColor={colors.popover}
          pop
          faces={[
            ...picked.map((bot) => ({ id: bot.id, avatar: mobileBotAvatarSource(bot) })),
            ...remote.map((bot) => ({
              id: `${bot.environmentId}:${bot.botId}`,
              avatar: mobileBotAvatarSource(bot)
            }))
          ]}
        />
        {picked.length + remote.length === 0 ? (
          // The desktop dialog's empty picture, so the space reads as the group's picture to come.
          <View className="absolute top-3 m-3.5 size-17 items-center justify-center rounded-full border border-dashed border-input">
            <Icon icon={Users} size={24} color={colors.mutedForeground} />
          </View>
        ) : null}
      </View>
      <View className="py-3">
        <TextField
          value={name}
          onChangeText={setName}
          placeholder={t('bots.groups.namePlaceholder', 'Name your group')}
          maxLength={BOT_GROUP_NAME_MAX_LENGTH}
        />
        {suggestion ? (
          <Pressable accessibilityRole="button" onPress={() => setName(suggestion)}>
            <Text variant="caption" tone="muted" className="pt-2 text-center">
              {t('bots.groups.useSuggestion', 'Use “{{name}}”', { name: suggestion })}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <ListGroup separatorInset={LIST_FACE_INSET}>
        {bots.map((bot) => {
          const checked = selected.includes(bot.id)
          return (
            <ListRow
              key={bot.id}
              title={bot.name}
              emphasis="content"
              subtitle={purposes.get(bot.id)}
              subtitleLines={1}
              leading={
                <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={LIST_FACE_SLOT} />
              }
              accessory={
                checked ? (
                  <Icon icon={Check} size={20} color={colors.brandText} />
                ) : (
                  <View className="w-5" />
                )
              }
              checked={checked}
              accessibilityRole="checkbox"
              disabled={busy}
              onPress={() => toggle(bot.id)}
            />
          )
        })}
      </ListGroup>
      {remote.length > 0 ? (
        // Kept as they are, so in a group of their own with no checks: none can be picked or dropped here.
        <ListSection
          className="-mx-4"
          footer={t(
            'bots.groups.remoteOnComputer',
            'Add or remove bots from other computers in Orca on {{host}}.',
            { host: hostName }
          )}
        >
          {remote.map((bot) => (
            <PaperListRow
              key={`${bot.environmentId}:${bot.botId}`}
              title={bot.name}
              leading={{
                kind: 'custom',
                node: <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={40} />,
                width: 40
              }}
              subtitle={bot.computer}
            />
          ))}
        </ListSection>
      ) : null}
      {missing ? <GroupNote>{missing}</GroupNote> : null}
      {defaultId && !selected.includes(defaultId) ? (
        <GroupNote>
          {t(
            'bots.groups.removingDefault',
            'Removing {{name}} changes Replies to Only when mentioned.',
            { name: bots.find((bot) => bot.id === defaultId)?.name }
          )}
        </GroupNote>
      ) : null}
      {outdatedPeer ? (
        <ListGroup>
          <HostUpdateNotice
            variant="row"
            serverName={outdatedPeer}
            feature={t(
              'bots.groups.peerNeedsNewerOrca',
              'Adding its bots to a group needs a newer version.'
            )}
          />
        </ListGroup>
      ) : error ? (
        <GroupNote error>{error}</GroupNote>
      ) : null}
    </BottomDrawer>
  )
}

/** The shared suggestion, in the phone's words. */
function suggestName(
  names: readonly string[],
  t: ReturnType<typeof useMobileTranslation>
): string | null {
  const suggestion = botGroupNameSuggestion(names)
  if (!suggestion) {
    return null
  }
  const text =
    suggestion.key === 'suggestTwo'
      ? t('bots.groups.suggestTwo', '{{a}} & {{b}}', suggestion.values)
      : suggestion.key === 'suggestThree'
        ? t('bots.groups.suggestThree', '{{a}}, {{b}} & {{c}}', suggestion.values)
        : t('bots.groups.suggestMore', '{{a}}, {{b}} & {{count}} more', suggestion.values)
  return sliceAtCodeUnitLimit(text, BOT_GROUP_NAME_MAX_LENGTH)
}

// A section footer's line (footnote, 32 from the edge) under the group it explains; an error is read out.
function GroupNote({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <View className="px-4 pt-2">
      <Text
        variant="footnote"
        tone={error ? 'danger' : 'muted'}
        accessibilityRole={error ? 'alert' : undefined}
        // Android announces newly shown text only through a live region.
        accessibilityLiveRegion={error ? 'polite' : undefined}
      >
        {children}
      </Text>
    </View>
  )
}
