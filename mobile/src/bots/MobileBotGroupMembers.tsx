import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { botErrorText, botFailureOutdatedPeer } from './core/bot-failure-message'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Check, Users } from 'lucide-react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { LIST_FACE_INSET, LIST_FACE_SLOT, ListGroup, ListRow } from '../components/list/ListGroup'
import { SettingsNote } from '../settings/settings-screen-frame'
import { TextField } from '../components/composer-input/TextField'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { PhoneBot } from './core/host-bots-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import { groupCreate, groupUpdate } from './bot-group-operations'
import { sendBotCreate } from './core/send-bot-create'
import { useBotPurposes } from './create/use-bot-purposes'
import { groupStylesSheet } from './mobile-bot-group-styles'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupMissing,
  botGroupNameSuggestion,
  botGroupPickOrder,
  botGroupUnchanged
} from '../../../src/shared/bots/groups/bot-group-pick'
import { sliceAtCodeUnitLimit } from '../../../src/shared/text/surrogate-safe-text-slice'
import { pressedStyle } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../theme/themed-styles'

/** New group and Edit group in one sheet: a live picture, the name, then the bots to pick. */
export function MobileBotGroupMembers({
  group,
  bots,
  client,
  place,
  hostName,
  onClose,
  onSaved
}: {
  group?: BotGroup
  bots: readonly PhoneBot[]
  client: RpcClient
  place: { pairedHostId: string; executionHost?: ExecutionHostId }
  /** The computer the group runs on, which its own bots are on. */
  hostName: string
  onClose: () => void
  onSaved: (group: BotGroup) => void
}) {
  const styles = useThemedStyles(groupStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  // In pick order: the picture and the suggested name follow it.
  const [selected, setSelected] = useState<string[]>(
    () => group?.members.map((member) => member.botId) ?? []
  )
  const [name, setName] = useState(group?.name ?? '')
  // A group that changes meanwhile keeps what was changed here, on top of how it is now.
  const [base, setBase] = useState(group)
  if (group && base && group.revision !== base.revision) {
    const before = base.members.map((member) => member.botId)
    const now = group.members.map((member) => member.botId)
    setBase(group)
    setName((current) => (current === base.name ? group.name : current))
    setSelected((current) => [
      ...now.filter((id) => current.includes(id) || !before.includes(id)),
      ...current.filter((id) => !before.includes(id) && !now.includes(id))
    ])
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outdatedPeer, setOutdatedPeer] = useState<string | null>(null)
  const purposes = useBotPurposes(client, place.pairedHostId, place.executionHost)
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
  // By id, since `picked` is empty until the bot list has loaded.
  const hasUnsavedDraft = group
    ? !botGroupUnchanged(
        { name: group.name, botIds: savedIds },
        name,
        botGroupPickOrder(savedIds, selected)
      )
    : name.trim() !== '' || selected.length > 0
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
        : groupCreate.interpret(
            await sendBotCreate(client, groupCreate.operation.method, (host, clientWriteId) =>
              groupCreate.request(host, { name: name.trim(), botIds, clientWriteId })
            )
          )
      onSaved(result.group)
    } catch (error) {
      setError(botErrorText(error))
      setOutdatedPeer(botFailureOutdatedPeer(error))
      setBusy(false)
    }
  }
  return (
    <BottomDrawer visible dismissible={!busy && !hasUnsavedDraft} onClose={onClose}>
      <SheetHeader
        title={
          group
            ? t('bots.groups.manageMembers', 'Manage members')
            : t('bots.groups.newGroup', 'New group')
        }
        leading={{
          label: t('bots.groups.cancel', 'Cancel'),
          symbol: 'close',
          onPress: onClose,
          disabled: busy
        }}
        trailing={{
          label: group ? t('bots.groups.save', 'Save') : t('bots.groups.create', 'Create'),
          symbol: 'check',
          onPress: () => void save(),
          disabled: missing !== null || unchanged,
          busy
        }}
      />
      <View style={styles.picture}>
        {/* Mounted while empty too, so the first face picked pops in like the rest. */}
        <MobileBotFaceStack
          slot={96}
          ringColor={colors.sheetSurface}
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
          <View style={[styles.emptyPicture, styles.emptyPictureOver]}>
            <Users size={28} strokeWidth={1.5} color={colors.textMuted} />
          </View>
        ) : null}
      </View>
      <View style={styles.nameField}>
        <TextField
          value={name}
          onChangeText={setName}
          editable={!busy}
          placeholder={t('bots.groups.namePlaceholder', 'Name your group')}
          maxLength={BOT_GROUP_NAME_MAX_LENGTH}
        />
        {suggestion ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => setName(suggestion)}
            style={({ pressed }) => pressed && pressedStyle}
          >
            <Text style={[styles.label, styles.centered, styles.suggestion]}>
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
                  <Check size={17} color={colors.textPrimary} strokeWidth={2.4} />
                ) : (
                  <View style={styles.checkSpace} />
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
        <View style={styles.remote}>
          <ListGroup separatorInset={LIST_FACE_INSET}>
            {remote.map((bot) => (
              <ListRow
                key={`${bot.environmentId}:${bot.botId}`}
                title={bot.name}
                emphasis="content"
                leading={
                  <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={LIST_FACE_SLOT} />
                }
                subtitle={bot.computer}
                subtitleLines={1}
              />
            ))}
          </ListGroup>
          <SettingsNote>
            {t(
              'bots.groups.remoteOnComputer',
              'Add or remove bots from other computers in Orca on {{host}}.',
              { host: hostName }
            )}
          </SettingsNote>
        </View>
      ) : null}
      {missing ? <SettingsNote>{missing}</SettingsNote> : null}
      {defaultId && !selected.includes(defaultId) ? (
        <SettingsNote>
          {t(
            'bots.groups.removingDefault',
            'Removing {{name}} changes Replies to Only when mentioned.',
            { name: bots.find((bot) => bot.id === defaultId)?.name }
          )}
        </SettingsNote>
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
        <SettingsNote error>{error}</SettingsNote>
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
